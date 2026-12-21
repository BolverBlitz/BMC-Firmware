/* Test-only Linux GPIO v2 driver. Linked only into the local test executable.
 * The chip is /dev/null. No ioctl is forwarded to hardware. */
#include <assert.h>
#include <errno.h>
#include <linux/gpio.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

static unsigned requested, explicit_levels, levels;
static int handles[4];

void start_case(void) {
    requested = explicit_levels = levels = 0;
    memset(handles, -1, sizeof handles);
}

unsigned observed(void) {
    return (requested << 8) | (explicit_levels << 4) | levels;
}

void drop_enable(void) {
    levels = 0;
}

int __wrap_ioctl(int fd, unsigned long op, void *arg) {
    if (op == GPIO_GET_CHIPINFO_IOCTL) {
        struct gpiochip_info *chip = arg;
        chip->lines = 4;
        strcpy(chip->name, "fixture");
        return 0;
    }
    if (op == GPIO_V2_GET_LINEINFO_IOCTL) {
        struct gpio_v2_line_info *line = arg;
        assert(line->offset < 4);
        /* Physical line order must not dictate the slot number. */
        snprintf(line->name, sizeof line->name, "node%u-en", 4 - line->offset);
        return 0;
    }
    if (op == GPIO_V2_GET_LINE_IOCTL) {
        struct gpio_v2_line_request *req = arg;
        assert(req->num_lines == 1 && req->offsets[0] < 4);
        assert(req->config.flags & GPIO_V2_LINE_FLAG_OUTPUT);
        unsigned slot = 3 - req->offsets[0], bit = 1u << slot;
        assert(!(requested & bit));
        requested |= bit;
        for (unsigned i = 0; i < req->config.num_attrs; ++i) {
            const struct gpio_v2_line_config_attribute *a = &req->config.attrs[i];
            if (a->attr.id != GPIO_V2_LINE_ATTR_ID_OUTPUT_VALUES) continue;
            assert(a->mask == 1);
            explicit_levels |= bit;
            if (a->attr.values & 1) levels |= bit;
        }
        req->fd = handles[slot] = dup(fd);
        assert(req->fd >= 0);
        return 0;
    }
    if (op == GPIO_V2_LINE_GET_VALUES_IOCTL) {
        struct gpio_v2_line_values *v = arg;
        assert(v->mask == 1);
        for (int i = 0; i < 4; ++i) {
            if (handles[i] != fd) continue;
            v->bits = (levels >> i) & 1;
            return 0;
        }
    }
    errno = ENOTTY;
    return -1;
}
