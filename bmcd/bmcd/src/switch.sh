# Process independent of HTTP and bmcd. The original boot profile remains in
# place until an explicit decision arrives after programming the switch.
set -eu
PATH=/sbin:/usr/sbin:/bin:/usr/bin
umask 077
dir=/run/tp2-web-switch
conf=/etc/tp2/network.conf
failed=/run/tp2-web-switch.failed
[ "$(pwd)" = "$dir" ] || exit 1
vids() {
    awk -F= '/^(native|vlan|vlans)=/ {gsub(/,/,"\n",$2);print $2}' "$1" | sort -un
}
clean_host() {
    # The firmware deletes per-port VLANs but does not pass "self" for br0.
    # Remove only memberships from our outgoing profile, never native VID 1.
    for v in $(vids "$2"); do
        [ "$v" != 1 ] || continue
        vids "$1" | grep -qx "$v" && continue
        bridge vlan del dev br0 vid "$v" self 2>/dev/null || true
    done
}
bond_mode() {
    awk '/^\[bond\]/{bond=1; next} /^\[/{bond=0} bond && /^mode=/{sub(/^mode=/,""); print; exit}' "$1"
}
split_uplinks() {
    awk -F= '/^\[port\.ge1\]$/{ge1=1; next} /^\[/{ge1=0} ge1 && $1=="vlan" && $2!=1 {split_uplink=1} END {exit !split_uplink}' "$1"
}
bond_ready() {
    case "$1" in
        802.3ad) /etc/network/tp2-bond-wait-lacp.sh bond0 "$2" ;;
        active-backup|balance-xor)
            nwait=$2
            while [ "$nwait" -gt 0 ]; do
                if [ "$1" = active-backup ]; then
                    grep -Eq '^ge[01]$' /sys/class/net/bond0/bonding/active_slave && return 0
                else
                    # A static LAG has carrier when at least one member is up.
                    grep -qx 1 /sys/class/net/bond0/carrier && return 0
                fi
                sleep 1
                nwait=$((nwait - 1))
            done
            return 1 ;;
    esac
}
configure_ge() {
    # Never use the full firmware apply here: it stops DHCP and tears down br0.
    if [ -e /sys/class/net/bond0 ]; then
        ip link set bond0 nomaster || return 1
        ip link set bond0 down || return 1
        ip link del bond0 || return 1
    fi
    if [ -z "$1" ]; then
        for dev in ge0 ge1; do
            ip link set "$dev" master br0 || return 1
            ip link set "$dev" up || return 1
        done
    else
        /etc/network/tp2-bond-up.sh "$1" || return 1
        ip link set bond0 master br0 || return 1
        grep -q "^$1 " /sys/class/net/bond0/bonding/mode || return 1
        for dev in ge0 ge1; do
            test "/sys/class/net/$dev/master" -ef /sys/class/net/bond0 || return 1
        done
        if [ "$1" = active-backup ]; then
            echo ge0 > /sys/class/net/bond0/bonding/primary || return 1
        fi
    fi
}
oldmode=$(bond_mode old)
newmode=$(bond_mode new)
set_links() {
    [ -n "${TP2_LINK_WORKER:-}" ] || return 0
    "$TP2_LINK_WORKER" --switch-links "$1"
}
node_vlans() {
    # bmcd supplies a list of changed nodes and canonical, validated INI files.
    # Read the live memberships so rollback also works after a partial apply.
    profile=$1
    for dev in $TP2_NODE_VLANS; do
        case "$dev" in node[1-4]) ;; *) return 1 ;; esac
        values=$(awk -F= -v section="[port.$dev]" '
            /^\[/ { active = ($0 == section); next }
            active && /^(vlan|native|vlans)=/ { gsub(/,/, " ", $2); print $2 }
        ' "$profile") || return 1
        set -- $values
        [ "$#" -gt 0 ] || return 1
        live=$(bridge vlan show dev "$dev") || return 1
        for vid in $(printf '%s\n' "$live" | awk -v dev="$dev" '
            $1 == dev && $2 ~ /^[0-9]+$/ { print $2 }
            $1 ~ /^[0-9]+$/ { print $1 }
        '); do
            bridge vlan del dev "$dev" vid "$vid" || return 1
        done
        bridge vlan add dev "$dev" vid "$1" pvid untagged || return 1
        shift
        for vid in "$@"; do
            bridge vlan add dev "$dev" vid "$vid" || return 1
        done
    done
}
run_profile() {
    mode=$(bond_mode "$1")
    if [ -n "${TP2_NODE_VLANS:-}" ]; then
        node_vlans "$1" || return 1
        return 0
    fi
    if [ "${TP2_LINKS_ONLY:-0}" = 1 ]; then
        if [ "$1" = new ]; then bond_ready "$mode" 30 || return 1; fi
        return 0
    fi
    if [ "$oldmode" != "$newmode" ]; then
        configure_ge "$mode" || return 1
    fi
    if grep -qx 'vlan_filtering=1' "$1"; then
        /usr/sbin/tp2-net-config post-up -c "$dir/$1" || return 1
        [ "$(cat /sys/class/net/br0/bridge/vlan_filtering)" = 1 ] || return 1
    else
        # Restore access VID 1 on every port before switching off filtering.
        reset=flat
        if [ -n "$mode" ]; then reset=bondflat; fi
        if [ "$(cat /sys/class/net/br0/bridge/vlan_filtering)" = 1 ]; then
            /usr/sbin/tp2-net-config post-up -c "$dir/$reset" || return 1
        fi
        ip link set br0 type bridge vlan_filtering 0 || return 1
        [ "$(cat /sys/class/net/br0/bridge/vlan_filtering)" = 0 ] || return 1
    fi
    if [ "$1" = new ]; then
        clean_host new old
        bond_ready "$mode" 30 || return 1
    else
        clean_host old new
    fi
    return 0
}
# S40 runs before S42 sets up VLANs. A split profile starts with GE0 only.
boot_profile() {
    echo '# TP2-Web DHCP uplink v1'
    if [ -n "$1" ]; then
        echo 'auto bond0'
        echo 'iface bond0 inet manual'
        echo "  pre-up /etc/network/tp2-bond-up.sh $1"
        echo '  pre-down /etc/network/tp2-bond-down.sh'
    fi
    echo 'auto br0'
    echo 'iface br0 inet dhcp'
    echo '  use bridge'
    if [ -n "$1" ]; then
        echo '  requires bond0'
        echo '  bridge-ports node1 node2 node3 node4 bond0'
    else
        if split_uplinks "$2"; then
            echo '  bridge-ports ge0'
        else
            echo '  bridge-ports node1 node2 node3 node4 ge0 ge1'
        fi
        echo '  pre-up /etc/network/set_br0_mac_pre_dhcp.sh'
    fi
    echo '  pre-up /etc/network/nfs_check'
    echo '  wait-delay 15'
    echo '  hostname $(hostname)'
}
interfaces=/etc/network/interfaces.d
save_profile() {
    cp new "$conf.web-new" || return 1
    oldsplit=0
    newsplit=0
    if split_uplinks old; then oldsplit=1; fi
    if split_uplinks new; then newsplit=1; fi
    if [ "$newmode" = "$oldmode" ] && [ "$newsplit" = "$oldsplit" ]; then
        mv "$conf.web-new" "$conf"
        return $?
    fi
    # Only replace the factory or firmware-generated DHCP entry or our exact
    # template. Never rewrite a custom ifupdown setup.
    set -- "$interfaces"/*
    [ "$#" = 1 ] && [ -f "$1" ] && [ ! -L "$1" ] || return 1
    case "$1" in "$interfaces/00-br0-flat"|"$interfaces/10-bond-lacp") ;; *) return 1;; esac
    # Includes the static LAG DHCP profile regenerated by tp2-net-config at boot.
    case "$(sha256sum "$1" | awk '{print $1}')" in
        47763a5939515ee6fc48a5635624801406134573c3b4bf05998aea194ead94e2|\
        68f1797d85958e5a602a9d26e29950f0f7e700d89f5cfd44da48ad6d40c382eb|\
        52fabc28da729cf8bae10698f11eabc18e2b593b66f777b621eea6659755f6c5|\
        c42a3c867f8045f7ca9302e934236fd2d87ad51167ff826dd4cb9101b7c13048|\
        cb5418bfc3c45fe92db416e68d76ceda89a8deb13af7c8b3083f7a5057652248) ;;
        *) boot_profile "$oldmode" old | cmp -s - "$1" || return 1 ;;
    esac
    cp -p "$1" "$dir/previous-boot" || return 1
    boot_profile "$newmode" new > "$interfaces/.tp2-new" || return 1
    chmod 644 "$interfaces/.tp2-new" || return 1
    mv "$interfaces/.tp2-new" "$1" || return 1
    if ! mv "$conf.web-new" "$conf"; then
        cp -p "$dir/previous-boot" "$1"
        return 1
    fi
    if [ -z "$newmode" ] && [ "$1" = "$interfaces/10-bond-lacp" ]; then
        mv "$1" "$interfaces/00-br0-flat" || logger -t tp2-web "Flat DHCP profile rename failed"
    fi
    return 0
}
cleanup() {
    trap - EXIT HUP TERM INT
    set +e
    if [ "$done" != 1 ]; then
        set_links old || { touch "$failed"; logger -t tp2-web "Link speed rollback failed"; }
        if [ "$profile_started" = 1 ]; then
            run_profile old || { touch "$failed"; logger -t tp2-web "Switch rollback failed"; }
        fi
    fi
    rm -f "$conf.web-new" "$dir/previous-boot"
    cd /
    rm -f "$dir"/id "$dir"/new "$dir"/old "$dir"/flat "$dir"/bondflat "$dir"/seconds "$dir"/tick "$dir"/keep "$dir"/undo "$dir"/decision
    rmdir "$dir"
}
done=0
profile_started=0
trap cleanup EXIT
trap 'exit 1' HUP TERM INT
rm -f "$failed"
echo keep > keep
echo undo > undo
if ! set_links new; then touch "$failed"; exit 1; fi
profile_started=1
if ! run_profile new; then touch "$failed"; exit 1; fi
n=120
while [ "$n" -gt 0 ]; do
    echo "$n" > tick
    mv tick seconds
    if [ -f decision ]; then
        if [ "$(cat decision)" = keep ]; then
            bond_ready "$newmode" 1 || { touch "$failed"; exit 1; }
            if [ -e "$conf" ]; then
                cmp -s old "$conf" || { touch "$failed"; exit 1; }
            elif ! grep -qx 'vlan_filtering=0' old; then
                touch "$failed"; exit 1
            fi
            save_profile || { touch "$failed"; exit 1; }
            done=1
        fi
        exit 0
    fi
    sleep 1
    n=$((n - 1))
done
