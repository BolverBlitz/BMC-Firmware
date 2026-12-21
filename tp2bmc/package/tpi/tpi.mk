###########################################################
# turing pi CLI
###########################################################
TPI_VERSION = local
TPI_SITE = $(TP2BMC_ROOT)/tpi
TPI_SITE_METHOD = local
TPI_OVERRIDE_SRCDIR_RSYNC_EXCLUSIONS = --exclude=/target
TPI_PRE_BUILD_HOOKS += TP2BMC_FETCH_CRATES
TPI_DEPENDENCIES += libopenssl
TPI_LICENSE = Apache-2.0
TPI_LICENSE_FILES = LICENSE
TPI_CARGO_INSTALL_OPTS = --features localhost,native-tls
TPI_CARGO_BUILD_OPTS = $(TPI_CARGO_INSTALL_OPTS)

$(eval $(cargo-package))
