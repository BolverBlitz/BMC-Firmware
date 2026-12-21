#!/bin/bash
# Exercise real Linux bind mounts in an isolated tmpfs. The web service and its
# HTTP health probe are stand-ins. No physical hardware or networking is used.
set -euo pipefail
if [ "${1:-}" != --isolated ]; then
    export ORIGINAL_MNT_NS=$(readlink /proc/self/ns/mnt)
    exec unshare --net --mount --pid --fork --mount-proc bash "$0" --isolated "$@"
fi
[ "$(readlink /proc/self/ns/mnt)" != "$ORIGINAL_MNT_NS" ] || exit 1
mount --make-rprivate /
mount -t tmpfs -o mode=755 tmpfs /run
fw=$(realpath "$2")
package=$(realpath "$3")
mkdir -p /run/lab/{bin,opt,site,init.d,overlay} /run/tp2-web
mount -t tmpfs -o size=48M tmpfs /run/lab/overlay
cp "$fw/usr/bin/bmcd" /run/lab/bin/bmcd
cp "$fw/srv/bmcd/www/index.html" /run/lab/site/
cp "$fw/etc/network/tp2-net-config.sh" /run/lab/net-config
cp "$fw/etc/bmcd/config.yaml" /run/lab/config.yaml
cd /run/tp2-web
gzip -dc "$package" | tar xf -
sha256sum -c SHA256SUMS >/dev/null
# Redirect every install location. Only stub the service and the ARM --version check.
sed -i -e 's@/opt/tp2-web@/run/lab/opt/tp2-web@g' \
    -e 's@/sys/bus/platform/devices/@/run/lab/supplies/@g' \
    -e 's@/sys/class/net/@/run/lab/net/@g' \
    -e 's@^    sleep 30$@    sleep 1@' \
    -e 's@/etc/init.d/@/run/lab/init.d/@g' -e 's@/mnt/overlay@/run/lab/overlay@g' \
    -e 's@^bin=/usr/bin/bmcd@bin=/run/lab/bin/bmcd@' -e 's@^site=/srv/bmcd/www@site=/run/lab/site@' \
    -e 's@/etc/network/tp2-net-config.sh@/run/lab/net-config@g' \
    -e 's@/etc/bmcd/config.yaml@/run/lab/config.yaml@g' \
    -e 's@^    \[ -x ./bmcd \].*@    [ -x ./bmcd ]@' \
    -e '/^running() {/,/^}/c running() { test -f /run/lab/active; }' \
    -e '/^stop() {/,/^}/c stop() { touch /run/lab/stopped; rm -f /run/lab/active; }' \
    -e '/^healthy() {/,/^}/c healthy() { running \&\& test -s "$site/index.html" \&\& { [ ! -f /run/lab/fail ] || ! mounted "$bin"; }; }' control.sh
sed -i 's@/opt/tp2-web@/run/lab/opt/tp2-web@g' S93tp2web
cat > /run/lab/init.d/S94bmcd <<'SH'
#!/bin/sh
echo start >> /run/lab/starts
touch /run/lab/active
if test -f /run/lab/flap; then
    echo 6 > /run/lab/net/node2/carrier_changes
fi
SH
chmod +x /run/lab/init.d/S94bmcd
touch /run/lab/active
sha256sum bmcd www/index.html control.sh S93tp2web > SHA256SUMS
for slot in 1 2 3 4; do
    mkdir -p "/run/lab/supplies/node$slot-power"
    echo disabled > "/run/lab/supplies/node$slot-power/state"
    mkdir -p "/run/lab/net/node$slot"
    echo 0 > "/run/lab/net/node$slot/carrier"
    echo 4 > "/run/lab/net/node$slot/carrier_changes"
done
cp -R /run/tp2-web /run/lab/package
check_refusal() {
    if sh control.sh "$1" > /run/lab/check.log 2>&1; then
        echo "unexpected success for $1"; exit 1
    fi
    grep -q 'Kein Dienstneustart' /run/lab/check.log
    test -e /run/lab/active
    test ! -e /run/lab/stopped
}
for slot in 1 2 3 4; do
    state="/run/lab/supplies/node$slot-power/state"
    echo enabled > "$state"
    check_refusal test
    check_refusal activate
    rm error
    echo unknown > "$state"
    check_refusal test
    rm "$state"
    check_refusal test
    echo disabled > "$state"
done
echo 'All slots checked before test and activation'
touch /run/lab/fail
if sh control.sh test; then echo 'failed health check was ignored'; exit 1; fi
cmp "$fw/usr/bin/bmcd" /run/lab/bin/bmcd
test -e /run/lab/active
rm /run/lab/fail error
sh control.sh test
cmp bmcd /run/lab/bin/bmcd
cmp www/index.html /run/lab/site/index.html
sh control.sh keep
umount /run/lab/site
umount /run/lab/bin/bmcd
/run/lab/init.d/S93tp2web start
cmp bmcd /run/lab/bin/bmcd
cmp www/index.html /run/lab/site/index.html
cd /run/lab/opt/tp2-web
rm /run/lab/stopped
echo enabled > /run/lab/supplies/node1-power/state
check_refusal restore
test -x /run/lab/init.d/S93tp2web
cmp bmcd /run/lab/bin/bmcd
echo disabled > /run/lab/supplies/node1-power/state
sh control.sh restore
cd /
cmp "$fw/srv/bmcd/www/index.html" /run/lab/site/index.html
cmp "$fw/usr/bin/bmcd" /run/lab/bin/bmcd
test -e /run/lab/active
test ! -e /run/lab/init.d/S93tp2web
test ! -e /run/lab/opt/tp2-web
echo 'Health failure, preview, install, boot and removal passed'
for mode in inconsistent success flap unhealthy; do
    cp -R /run/lab/package /run/tp2-web
    cd /run/tp2-web
    rm -f /run/lab/stopped /run/lab/flap /run/lab/fail
    : > /run/lab/starts
    for slot in 1 2 3 4; do
        echo enabled > "/run/lab/supplies/node$slot-power/state"
        echo 1 > "/run/lab/net/node$slot/carrier"
        echo 4 > "/run/lab/net/node$slot/carrier_changes"
    done
    case "$mode" in
        inconsistent)
            echo 0 > /run/lab/net/node2/carrier
            if sh control.sh test-live; then exit 1; fi
            test ! -e /run/tp2-web
            test ! -e /run/lab/stopped
            test ! -s /run/lab/starts
            cd /
            continue;;
        flap) touch /run/lab/flap;;
        unhealthy) touch /run/lab/fail;;
    esac
    if [ "$mode" = success ]; then
        sh control.sh test-live
        test -f active
    else
        if sh control.sh test-live; then exit 1; fi
        test -f error
        test ! -e active
        if sh control.sh keep; then exit 1; fi
    fi
    test "$(wc -l < /run/lab/starts)" -eq 1
    cmp bmcd /run/lab/bin/bmcd
    if sh control.sh restore; then exit 1; fi
    test "$(wc -l < /run/lab/starts)" -eq 1
    for slot in 1 2 3 4; do
        echo disabled > "/run/lab/supplies/node$slot-power/state"
        echo 0 > "/run/lab/net/node$slot/carrier"
    done
    sh control.sh restore
    cd /
    cmp "$fw/usr/bin/bmcd" /run/lab/bin/bmcd
    test ! -e /run/tp2-web
done
echo 'Live preflight, success, link flap, HTTPS failure and manual recovery passed'
