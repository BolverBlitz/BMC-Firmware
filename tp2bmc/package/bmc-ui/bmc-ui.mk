###########################################################
#
# bmc-ui
###########################################################

BMC_UI_VERSION = local
BMC_UI_SITE = $(TP2BMC_ROOT)/bmc-ui
BMC_UI_SITE_METHOD = local
BMC_UI_OVERRIDE_SRCDIR_RSYNC_EXCLUSIONS = --exclude=/node_modules --exclude=/dist \
	--exclude=/test-results --exclude=/playwright-report
BMC_UI_DEPENDENCIES = host-nodejs
BMC_UI_LICENSE = GPL-2.0
BMC_UI_LICENSE_FILES = LICENSE
BMC_UI_COMMIT = $(or $(VITE_FIRMWARE_COMMIT),$(shell git -C "$(TP2BMC_ROOT)" rev-parse HEAD 2>/dev/null))

define BMC_UI_BUILD_CMDS
	cd $(@D) && $(HOST_MAKE_ENV) npm ci --no-fund --no-audit
	cd $(@D) && $(HOST_MAKE_ENV) VITE_FIRMWARE_COMMIT="$(BMC_UI_COMMIT)" npm run build
endef

define BMC_UI_INSTALL_TARGET_CMDS
	$(INSTALL) -d -m 755 $(TARGET_DIR)/srv/bmcd/www
	rsync -a --delete $(@D)/dist/ $(TARGET_DIR)/srv/bmcd/www/
endef

$(eval $(generic-package))
