TP2BMC_ROOT = $(abspath $(BR2_EXTERNAL_TP2BMC_PATH)/..)

# Local sources skip Buildroot's download-time Cargo vendoring. Populate its
# shared cache from the lockfile before the standard offline build and install.
define TP2BMC_FETCH_CRATES
	cd $(@D) && $(HOST_MAKE_ENV) $(PKG_COMMON_CARGO_ENV) \
		cargo fetch --locked --target $(RUSTC_TARGET_NAME)
endef

include $(sort $(wildcard $(BR2_EXTERNAL_TP2BMC_PATH)/package/*/*.mk))
