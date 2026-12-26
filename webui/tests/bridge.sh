#!/bin/bash
# Run only in a dedicated network + mount namespace. No physical NICs.
set -euo pipefail
if [ "${1:-}" != --isolated ]; then
    export ORIGINAL_NET_NS=$(readlink /proc/self/ns/net)
    exec unshare --net --mount --pid --fork --mount-proc bash "$0" --isolated "$@"
fi
[ "$(ls /sys/class/net | wc -l)" -ge 1 ]
[ "$(ip -o link |wc -l)" -eq 1 ] && ip link show lo >/dev/null || exit 1
[ "$(readlink /proc/self/ns/net)" != "$ORIGINAL_NET_NS" ] || exit 1
mount --make-rprivate /
mount -t sysfs sys /sys
mount -t tmpfs -o mode=755 tmpfs /run
fw=$(realpath "$2")
src=$(realpath "$3")
mkdir -p /run/tp2-test
cd /run/tp2-test
sed -e 's@/etc/network/tp2-lag-bridge-fixup-refresh.sh@/run/tp2-test/refresh@g' "$fw/etc/network/tp2-net-config.sh" > tool
cp "$fw/etc/network/tp2-bond-up.sh" "$fw/etc/network/tp2-bond-wait-lacp.sh" .
chmod +x tp2-bond*.sh
# Never load a host module or query the host kernel log in this namespace.
sed -i '/^modprobe /d; /^if dmesg /,$d' tp2-bond-up.sh
cp "$fw/etc/network/tp2-lag-bridge-fixup-refresh.sh" refresh
chmod +x tool refresh
mkdir interfaces.d
cp "$fw/etc/network/interfaces.d/00-br0-flat" interfaces.d/
sed -e 's@^interfaces=/etc/network/interfaces.d@interfaces=/run/tp2-test/interfaces.d@' -e 's@/etc/network/tp2-bond-@/run/tp2-test/tp2-bond-@g' -e 's/bond_ready "$mode" 30/bond_ready "$mode" 10/' -e 's@/usr/sbin/tp2-net-config@/run/tp2-test/tool@g' -e 's@/etc/tp2/network.conf@/run/tp2-test/network.conf@g' -e 's/^n=120$/n=4/' "$src" > driver
ip link add br0 type bridge
ip link set br0 up
for dev in node1 node2 node3 node4 ge0 ge1; do
    ip link add "$dev" type dummy
    ip link set "$dev" master br0
    ip link set "$dev" up
done
write_config() {
    printf '[bridge]\nip=dhcp\nvlan_filtering=1\n[bond]\nenabled=0\n'
    for dev in node1 node2 node3 node4 ge0 ge1; do
        printf '[port.%s]\n' "$dev"
        case "$dev-$1" in
            node2-trunk) printf 'mode=access\nvlan=20\n';;
            ge0-trunk) printf 'mode=trunk\nnative=1\nvlans=20,30\n';;
            node3-split|node4-split|ge1-split) printf 'mode=access\nvlan=30\n';;
            *) printf 'mode=access\nvlan=1\n';;
        esac
    done
}
dir=/run/tp2-web-switch
run_test() {
    mkdir "$dir"
    write_config flat > "$dir/flat"
    if [ -e network.conf ]; then cp network.conf "$dir/old"; else printf '[bridge]\nvlan_filtering=0\n' > "$dir/old"; fi
    if [ "$1" = flat ]; then printf '[bridge]\nvlan_filtering=0\n' > "$dir/new"; else write_config "$1" > "$dir/new"; fi
    (cd "$dir" && sh /run/tp2-test/driver) &
    pid=$!
    for _ in {1..100}; do test -s "$dir/seconds" && break; sleep .05; done
    test -s "$dir/seconds"
    bridge vlan show
    if [ "$1" = trunk ]; then
        bridge vlan show dev node2 | grep -Eq '20 +PVID Egress Untagged'
        bridge vlan show dev ge0 | grep -Eq '^ +30'
        bridge vlan show dev br0 | grep -Eq ' 1 +PVID Egress Untagged'
    fi
    if [ "$2" != timeout ]; then ln "$dir/$2" "$dir/decision"; fi
    wait "$pid"
    [ ! -e "$dir" ]
    [ ! -f /run/tp2-web-switch.failed ]
    echo "OK $1 $2"
}
run_test trunk timeout
[ ! -e network.conf ] && [ "$(cat /sys/class/net/br0/bridge/vlan_filtering)" = 0 ]
run_test trunk keep
grep -qx 'vlan=20' network.conf
run_test flat undo
[ "$(cat /sys/class/net/br0/bridge/vlan_filtering)" = 1 ]
bridge vlan show dev node2 | grep -Eq '20 +PVID Egress Untagged'
run_test flat keep
[ "$(cat /sys/class/net/br0/bridge/vlan_filtering)" = 0 ]
grep -qx 'vlan_filtering=0' network.conf
if bridge vlan show dev br0 | grep -Eq '^ +(20|30)$'; then exit 1; fi
echo "all switch transitions passed"

run_test split timeout
grep -qx 'vlan_filtering=0' network.conf
run_test split keep
grep -qx '  bridge-ports ge0' interfaces.d/00-br0-flat
sed '/^# --- main ---/,$d' tool > generator
mkdir boot-interfaces
sh -c '. ./generator; CONF=/run/tp2-test/network.conf; INTERFACES_D=boot-interfaces; write_interfaces_profile'
cmp interfaces.d/00-br0-flat boot-interfaces/00-br0-flat
# Simulate S40 bringing up only the management port at boot.
for dev in node1 node2 node3 node4 ge1; do
    ip link set "$dev" nomaster
done
sh ./tool post-up -c network.conf
for dev in node3 node4 ge1; do
    bridge vlan show dev "$dev" | grep -Eq '30 +PVID Egress Untagged'
    ! bridge vlan show dev "$dev" | grep -Eq '[[:space:]]1([[:space:]]|$)' || exit 1
done
for dev in node1 node2 ge0; do
    bridge vlan show dev "$dev" | grep -Eq ' 1 +PVID Egress Untagged'
    ! bridge vlan show dev "$dev" | grep -Eq '[[:space:]]30([[:space:]]|$)' || exit 1
done
run_test flat keep
grep -qx '  bridge-ports node1 node2 node3 node4 ge0 ge1' interfaces.d/00-br0-flat
echo "OK split uplinks timeout, commit, boot profile, and restored VLAN isolation"

# Dummy ports have no copper PHY. Exercise the real trial worker with a helper
# that records which profile it was asked to apply, including on failure.
cat > mock-links <<'EOF'
#!/bin/sh
set -eu
test "$1" = --switch-links
echo "$2" >> /run/tp2-test/link-calls
test "$2" != new || test ! -f /run/tp2-test/reject-links
EOF
chmod +x mock-links
for action in timeout undo reject keep; do
    mkdir "$dir"
    cp network.conf "$dir/old"
    { echo '# link speed change'; cat network.conf; } > "$dir/new"
    : > link-calls
    case "$action" in
        keep|undo) echo "$action" > "$dir/decision" ;;
        reject) touch reject-links ;;
    esac
    result=0
    (cd "$dir" && TP2_LINKS_ONLY=1 TP2_LINK_WORKER=/run/tp2-test/mock-links sh /run/tp2-test/driver) || result=$?
    test ! -d "$dir"
    if [ "$action" = reject ]; then
        test "$result" != 0 && test -f /run/tp2-web-switch.failed || exit 1
        rm reject-links
    else
        test "$result" = 0 && test ! -f /run/tp2-web-switch.failed || exit 1
    fi
    if [ "$action" = keep ]; then
        test "$(cat link-calls)" = new
        grep -qx '# link speed change' network.conf
    else
        test "$(cat link-calls)" = $'new\nold'
        if grep -qx '# link speed change' network.conf; then exit 1; fi
    fi
    echo "OK link speed $action"
done

# Replace dummy uplinks with two real virtual Ethernet pairs.
for i in 0 1; do
    ip link del ge$i
    ip link add ge$i type veth peer name peer$i
    ip link set ge$i master br0
    ip link set ge$i up
    ip link set peer$i up
done
write_config flat > flat
ip link add bond0 type bond
trial() {
    mkdir "$dir"
    cp network.conf "$dir/old"
    cp flat "$dir/flat"
    if [ "$1" = independent ]; then
        printf '[bridge]\nvlan_filtering=0\n' > "$dir/new"
    else
        printf '[bridge]\nip=dhcp\nvlan_filtering=0\n[bond]\nenabled=1\nmode=%s\n' "$1" > "$dir/new"
    fi
    (cd "$dir" && sh /run/tp2-test/driver) &
    pid=$!
    for _ in {1..300}; do
        [ ! -d "$dir" ] && break
        [ -s "$dir/seconds" ] && break
        sleep .05
    done
    if [ "$2" = reject ]; then
        ! wait "$pid" || exit 1
        test -f /run/tp2-web-switch.failed
        test ! -d "$dir"
        return
    fi
    test -s "$dir/seconds"
    if [ "$2" != timeout ]; then ln "$dir/$2" "$dir/decision"; fi
    wait "$pid"
    test ! -f /run/tp2-web-switch.failed
    test ! -d "$dir"
}
master() { test "/sys/class/net/$1/master" -ef "/sys/class/net/$2"; }
trial active-backup timeout
master ge0 br0 && master ge1 br0 || exit 1
trial active-backup keep
master bond0 br0
grep -qx 'mode=active-backup' network.conf
grep -q 'bridge-ports node1 node2 node3 node4 bond0' interfaces.d/00-br0-flat
sh -c '. ./generator; CONF=/run/tp2-test/network.conf; INTERFACES_D=boot-interfaces; write_interfaces_profile'
grep -q 'tp2-bond-up.sh ha$' boot-interfaces/10-bond-lacp
if grep -q 'wait-lacp' boot-interfaces/10-bond-lacp; then exit 1; fi
grep -qx ge0 /sys/class/net/bond0/bonding/active_slave
ip link set peer0 down
sleep 1
grep -qx ge1 /sys/class/net/bond0/bonding/active_slave
ip link set peer0 up
sleep 1
grep -qx ge1 /sys/class/net/bond0/bonding/active_slave
ip link set peer1 down
sleep 1
grep -qx ge0 /sys/class/net/bond0/bonding/active_slave
ip link set peer1 up
echo "OK Active-Backup: timeout, commit, boot profile, sticky GE1 and return to GE0"
trial 802.3ad reject
grep -q '^active-backup ' /sys/class/net/bond0/bonding/mode
grep -qx 'mode=active-backup' network.conf
echo "OK missing LACP partner rejected, backup restored"
ip link add partner type bond mode 802.3ad miimon 100 lacp_rate fast
for i in 0 1; do
    ip link set peer$i down
    ip link set peer$i master partner
done
ip link set partner up
trial 802.3ad keep
grep -qx 'mode=802.3ad' network.conf
./tp2-bond-wait-lacp.sh partner 5
master bond0 br0
master ge0 bond0
master ge1 bond0
echo "OK LACP both ports negotiated"
trial independent undo
./tp2-bond-wait-lacp.sh bond0 10
ip link set partner down
trial independent keep
master ge0 br0
master ge1 br0
test ! -e /sys/class/net/bond0
grep -q "bridge-ports node1 node2 node3 node4 ge0 ge1" interfaces.d/00-br0-flat
echo "OK LACP rollback and return to independent ports"

ip link del partner
ip netns add static-peer
ip -n static-peer link add partner type bond mode balance-xor miimon 100 xmit_hash_policy layer2+3
for i in 0 1; do
    ip link set peer$i down
    ip link set peer$i netns static-peer
    ip -n static-peer link set peer$i master partner
    ip -n static-peer link set peer$i up
done
ip addr add 192.0.2.1/24 dev br0
ip -n static-peer addr add 192.0.2.2/24 dev partner
ip -n static-peer link set partner up
trial balance-xor timeout
master ge0 br0 && master ge1 br0 || exit 1
trial balance-xor keep
master bond0 br0
master ge0 bond0
master ge1 bond0
grep -qx 'balance-xor 2' /sys/class/net/bond0/bonding/mode
grep -q '^layer2+3 ' /sys/class/net/bond0/bonding/xmit_hash_policy
grep -qx 'mode=balance-xor' network.conf
grep -q 'tp2-bond-up.sh balance-xor' interfaces.d/00-br0-flat
! grep -q 'wait-lacp' interfaces.d/00-br0-flat || exit 1
for i in 0 1; do
    ip -n static-peer link set peer$i down
    sleep 1
    ping -I br0 -c 1 -W 2 192.0.2.2
    ip -n static-peer link set peer$i up
done
ip netns del static-peer
echo "OK static LAG timeout, commit and forwarding over either link"
