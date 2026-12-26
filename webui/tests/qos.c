// SPDX-License-Identifier: GPL-2.0
// Host simulation of register transactions. No access to hardware.
#include <assert.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef unsigned long long u64;
#define ARRAY_SIZE(x) (sizeof(x)/sizeof(*(x)))
#define BIT(n) (1U << (n))
#define BUILD_BUG_ON(x) _Static_assert(!(x), "capacity")
#define HZ 100
#define get_random_u32() 1234U
#define mod_delayed_work(wq, work, ticks) (delay = (ticks))
#define cancel_delayed_work(work) (delay = 0)
#define time_after_eq(a,b) ((long)((a)-(b))>=0)
#define mutex_lock(lock) ((void)0)
#define mutex_unlock(lock) ((void)0)
#define capable(cap) 1
#define dev_get_drvdata(dev) ((dev)->priv)
#define time_before(a,b) (!time_after_eq(a,b))
#define DIV_ROUND_UP(n,d) (((n)+(d)-1)/(d))
#define sysfs_emit(buf, ...) snprintf(buf, 4096, __VA_ARGS__)
#define sysfs_emit_at(buf, off, ...) snprintf((buf)+(off), 4096-(off), __VA_ARGS__)
#define ktime_get_ns() 0ULL
#define to_delayed_work(w) ((struct delayed_work *)(w))
#define container_of(p,t,f) ((t *)((char *)(p)-offsetof(t,f)))
struct work_struct { int unused; };
struct device_attribute { int unused; };
struct device { struct realtek_priv *priv; };
struct realtek_priv { struct rtl8365mb *chip_data; };
struct rtl8365mb { struct tp2_state *tp2; struct realtek_priv *priv; };
struct rtl8365mb_mib_counter { int offset, length; };
enum { RTL8365MB_MIB_ifInOctets, RTL8365MB_MIB_ifOutOctets };
static const struct rtl8365mb_mib_counter rtl8365mb_mib_counters[2];
static int rtl8365mb_mib_counter_read(struct realtek_priv *priv, int port,
                                     int offset, int length, u64 *value)
{
    assert(priv && priv->chip_data && priv->chip_data->tp2);
    *value = 0;
    return 0;
}
static unsigned long delay;
static unsigned long jiffies;
struct delayed_work { int unused; };
struct mutex { int unused; };
struct regmap { u16 v[4096]; int fail; };
static int regmap_read(struct regmap *m,u16 r,unsigned int *v)
{
    assert(r<4096); *v=m->v[r]; return 0;
}
static int regmap_update_bits(struct regmap *m,u16 r,u16 mask,u16 v)
{
    assert(r<4096);
    m->v[r]=(m->v[r]&~mask)|(v&mask);
    return --m->fail==0 ? -EIO : 0;
}
static int kstrtou32(char *s, int radix, u32 *out)
{
    char *end;
    unsigned long v=strtoul(s,&end,radix);
    if (!*s || *end || v>UINT32_MAX) return -EINVAL;
    *out=v;
    return 0;
}
#include "policy.inc"

static void expect_unavailable(struct device *dev)
{
    char buf[4096];
    assert(tp2_qos_show(dev, NULL, buf) == -ENODEV);
    assert(tp2_qos_store(dev, NULL, "confirm 1234", 12) == -ENODEV);
    assert(tp2_octets_show(dev, NULL, buf) == -ENODEV);
}

int main(void)
{
    struct tp2_state q={0};
    struct device dev={0};
    struct realtek_priv priv={0};
    struct rtl8365mb mb={.priv=&priv};
    char buf[4096];
    expect_unavailable(&dev);
    dev.priv=&priv;
    expect_unavailable(&dev);
    priv.chip_data=&mb;
    expect_unavailable(&dev);
    mb.tp2=&q;
    assert(tp2_qos_show(&dev, NULL, buf)>0 && !strncmp(buf,"idle\n",5));
    assert(tp2_octets_show(&dev, NULL, buf)>0);
    struct regmap m={0};
    struct tp2_policy p[6]={0}, empty[6]={0};
    char good[]="node1 0 0 0\nnode2 100000 250000 7\nnode3 0 0 0\nnode4 0 0 0\nge0 0 0 0\nge1 1000000 8 2\n";
    char bad[]="node1 7 0 0\n";
    assert(tp2_parse(good,p)==0 && tp2_parse(bad,empty)==-EINVAL);
    q.map=&m;
    for (int i=0;i<4096;i++) m.v[i]=(i*317+0x8041)&0xffff;
    struct regmap original=m;
    tp2_plan(&q,empty);
    for (unsigned i=0;i<q.count;i++)
        q.fields[i].original=m.v[q.fields[i].reg]&q.fields[i].mask;
    assert(!tp2_apply(&q,p));
    assert(q.id && tp2_apply(&q,p)==-EBUSY);
    assert(m.v[0x2f]==12500 && m.v[0x38e]==31250);
    assert((m.v[0x877]&0x70)==0x70);
    assert((m.v[0x878]&0x700)==0x200);
    assert(m.v[0xcf]==(125000&65535) && (m.v[0xd0]&7)==1);
    assert(m.v[0x398]==1 && (m.v[0x399]&7)==0);
    assert((m.v[0x889]&0x6f)==0x6f && !(m.v[0x302]&0xffff));
    assert((m.v[0x304]&255)==(original.v[0x304]&255));
    int writes=-m.fail;
    assert(!tp2_undo(&q) && !memcmp(m.v,original.v,sizeof(m.v)));
    for(int i=1;i<=writes;i++){
        m.fail=i;
        assert(tp2_apply(&q,p)==-EIO);
        assert(!q.id && !memcmp(m.v,original.v,sizeof(m.v)));
    }
    assert(!tp2_apply(&q,p));
    q.id=0; // confirmed
    struct regmap accepted=m;
    assert(!tp2_apply(&q,empty));
    assert(!memcmp(m.v,original.v,sizeof(m.v)));
    assert(!tp2_undo(&q) && !memcmp(m.v,accepted.v,sizeof(m.v)));
    assert(!tp2_apply(&q,empty) && delay==120*HZ);
    assert(tp2_qos_store(&dev,NULL,"confirm 987",11)==-ESTALE);
    jiffies=119*HZ;
    tp2_expire((struct work_struct *)&q.timeout);
    assert(q.id);
    jiffies+=HZ;
    tp2_expire((struct work_struct *)&q.timeout);
    assert(!q.id && !memcmp(m.v,accepted.v,sizeof(m.v)));
    assert(!tp2_apply(&q,empty));
    assert(tp2_qos_store(&dev,NULL,"revert 1234",11)==11 && !q.id && !delay);
    assert(!memcmp(m.v,accepted.v,sizeof(m.v)));
    assert(!tp2_apply(&q,empty));
    assert(tp2_qos_store(&dev,NULL,"confirm 1234",12)==12 && !q.id && !delay);
    assert(!memcmp(m.v,original.v,sizeof(m.v)));
    printf("Limits, priorities, snapshot, reset, undo and %d injected SMI errors passed\n",writes);
}
