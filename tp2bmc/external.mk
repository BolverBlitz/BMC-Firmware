TP2BMC_ROOT = $(abspath $(BR2_EXTERNAL_TP2BMC_PATH)/..)

# The 7.3 driver series skips upstream backports and adds the board's QoS
# header. No UAPI headers are changed, so the toolchain uses vanilla headers.
ifeq ($(BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE),"7.3.11")
define TP2BMC_PATCH_LINUX
	bash "$(TP2BMC_ROOT)/webui/kernel/patch-linux.sh" "$(@D)" "$(TP2BMC_ROOT)" "7.3.11"
endef
LINUX_POST_PATCH_HOOKS += TP2BMC_PATCH_LINUX
endif

# Local sources skip Buildroot's download-time Cargo vendoring. Populate its
# shared cache from the lockfile before the standard offline build and install.
define TP2BMC_FETCH_CRATES
	cd $(@D) && $(HOST_MAKE_ENV) $(PKG_COMMON_CARGO_ENV) \
		cargo fetch --locked --target $(RUSTC_TARGET_NAME)
endef

include $(sort $(wildcard $(BR2_EXTERNAL_TP2BMC_PATH)/package/*/*.mk))
