// SPDX-License-Identifier: GPL-2.0
/* Host-side register model for the TP2 DesignWare UART patch series. */
#include <assert.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <linux/serial_reg.h>

typedef uint32_t u32;
struct dw8250_data {
	struct { unsigned int usr_reg; } *pdata;
	unsigned int uart_16550_compatible, in_idle, hw_frame_time;
};
struct uart_port {
	struct dw8250_data *private_data;
	unsigned int frame_time;
	unsigned int (*serial_in)(struct uart_port *, unsigned int);
};
struct uart_8250_port {
	unsigned int lcr, ier, mcr, fcr, capabilities, lsr_saved_flags, dma;
};
static struct uart_8250_port up_model = { .lcr = 3, .ier = 5 };
static unsigned int lcr, ier, divisor, ignored, attempts, busy_ns;

#define to_dw8250_data(d) (d)
#define up_to_u8250p(p) (&up_model)
#define lockdep_assert_held_once(...) ((void)0)
#define UART_CAP_FIFO 1
#define DW_UART_USR 31
#define DW_UART_USR_BUSY 1
#define max(a, b) ((a) > (b) ? (a) : (b))
#define serial8250_clear_fifos(up) ((void)0)
#define serial8250_fifo_wait_for_lsr_thre(...) ((void)0)
#define serial8250_rx_dma_flush(up) ((void)0)
#define serial8250_tx_dma_running(up) 0
#define serial8250_tx_dma_pause(up) ((void)0)
#define serial8250_tx_dma_resume(up) ((void)0)
#define serial_lsr_in(up) 0
#define dw8250_force_idle(p) ((void)0)

static void ndelay(unsigned int ns)
{
	busy_ns -= ns < busy_ns ? ns : busy_ns;
}

static unsigned int serial_port_in(struct uart_port *p, unsigned int reg)
{
	if (reg == DW_UART_USR)
		return busy_ns ? DW_UART_USR_BUSY : 0;
	assert(reg == UART_LCR);
	return lcr;
}

static void serial_port_out(struct uart_port *p, unsigned int reg, u32 value)
{
	if (reg == UART_IER) {
		/* Offset 1 would corrupt the divisor while DLAB is set. */
		assert(!(lcr & UART_LCR_DLAB));
		ier = value;
	} else {
		assert(reg == UART_MCR || reg == UART_FCR);
	}
}

static void dw8250_raw_write_lcr(struct uart_port *p, u32 value)
{
	attempts++;
	if (!(value & UART_LCR_DLAB) && ignored)
		ignored--;
	else
		lcr = value;
}

static void serial_dl_write(struct uart_8250_port *up, unsigned int quot)
{
	assert(lcr & UART_LCR_DLAB);
	divisor = quot;
}

#include "driver.inc"

int main(void)
{
	struct dw8250_data data = { 0 };
	struct uart_port port = {
		.private_data = &data, .frame_time = 1041667,
		.serial_in = serial_port_in,
	};

	/* Probe left DLAB set. The first two attempts to clear it are lost. */
	lcr = UART_LCR_DLAB;
	ignored = 2;
	dw8250_set_divisor(&port, 9600, 156, 0);
	assert(!data.in_idle && lcr == 3 && ier == 5 && divisor == 156);

	/* A break frame at 9600 lasts longer than all polls at 115200. */
	busy_ns = port.frame_time;
	port.frame_time = 86806;
	ignored = 1;
	dw8250_set_divisor(&port, 115200, 13, 0);
	assert(!data.in_idle && lcr == 3 && ier == 5 && divisor == 13);
	assert(data.hw_frame_time == port.frame_time);

	/* Even a permanent failure must return without writing IER into DLH. */
	lcr = UART_LCR_DLAB;
	ignored = 10000;
	attempts = 0;
	dw8250_set_divisor(&port, 115200, 14, 0);
	assert(!data.in_idle && attempts == 1000 && divisor == 13);
	dw8250_idle_exit(&port);
	assert(lcr == UART_LCR_DLAB && attempts == 2000);

	/* A normal LCR write outside set_divisor also needs the retry path. */
	ignored = 2;
	dw8250_check_lcr(&port, UART_LCR, 3);
	assert(lcr == 3 && !ignored);
	puts("UART: DLAB recovery, IER protection, BUSY timing and retry limit passed");
	return 0;
}
