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
#define tp2_mb(dev) (dev)
#define to_delayed_work(w) ((struct delayed_work *)(w))
#define container_of(p,t,f) ((t *)((char *)(p)-offsetof(t,f)))
struct work_struct { int unused; };
struct device_attribute { int unused; };
struct device { struct tp2_state *tp2; };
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

int main(void)
{
    struct tp2_state q={0};
    struct device dev={.tp2=&q};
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
