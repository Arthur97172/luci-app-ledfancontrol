#
# Copyright (C) 2026 Arthur97172 <arthur97172@outlook.com>
#
# This is free software, licensed under the GNU General Public License v3.0
# (SPDX: GPL-3.0-only).
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-ledfancontrol
PKG_VERSION:=1.2.0
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

LUCI_TITLE:=LuCI app for the factory RGB LED and the cooling fan (LED & Fan Control)
LUCI_DEPENDS:=+luci-base
LUCI_PKGARCH:=all
LUCI_URL:=https://github.com/Arthur97172/luci-app-ledfancontrol
LUCI_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

# ---------------------------------------------------------------------------
# Simplified Chinese ships as its own luci-i18n-ledfancontrol-zh-cn package.
#
# luci.mk builds one translation package per directory under ./po, but only for
# directory names that also appear in its built-in LUCI_LANG.* table: luci.mk
# collects the directory names into LUCI_LANGUAGES and emits a LuciTranslation
# package for each one it recognises. The directory is therefore po/zh_Hans -
# the spelling in that table - and luci.mk turns it into
# luci-i18n-ledfancontrol-zh-cn, whose install rule compiles po/zh_Hans/*.po
# with po2lmo into usr/lib/lua/luci/i18n/ and ships a uci-defaults that
# registers 简体中文 in luci.languages.
#
# The catalog is named ledfancontrol.zh-cn.lmo rather than
# ledfancontrol.zh_Hans.lmo because LUCI_LC_ALIAS.zh_Hans=zh-cn supplies the
# tag LuCI itself uses for the compiled catalog. That name is load bearing:
# the ucode dispatcher loads every *.zh-cn.lmo in that directory, so it must
# not change.
#
# English needs no file at all: LuCI's _() returns the msgid unchanged when no
# translation matches, so the English strings in ledfancontrol.js are their own
# translation. That is also where the package's English name, "LED & Fan
# Control", comes from - it is the msgid translated to 灯光与风扇 here.
# ---------------------------------------------------------------------------

# The translation package would otherwise take its version from luci.mk's
# findrev helper, which derives it from the newest commit touching po/ - and
# falls back to plain file mtimes when there is no git history, as in a CI
# checkout. Pinning it to the release version keeps every package in a release
# telling the same story. luci.mk assigns PKG_PO_VERSION with ?=, so this
# definition is respected, and it also skips findrev during the package scan.
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)

# ---------------------------------------------------------------------------
# uninstall
#
# luci.mk/BuildPackage turns these two variables into the package manager's
# prerm and postrm scripts. The hardware restore itself lives in the daemon's
# `restore` argument: putting the LEDs back means reading the same per-boot
# snapshot auto mode reads, and reimplementing that here would let the two
# copies drift apart.
#
# On the apk build the prerm content becomes the package's pre-deinstall
# script. On the opkg build (24.10) the generated prerm only calls
# default_prerm, and this content is installed beside it as `<pkg>.prerm-pkg`,
# which default_prerm sources before it stops init scripts. Both paths were
# verified against the per-manager packaging, so the script is not dead code
# on either one.
#
# Both scripts skip when IPKG_INSTROOT is set (the package is being installed
# into an image, not onto a running system) and when PKG_UPGRADE is 1 (opkg
# runs prerm/postrm during an upgrade too; an upgrade must keep the settings).
# apk runs neither script on an upgrade - it has separate pre/post-upgrade
# scripts - but the guard costs nothing and covers the opkg build.
# ---------------------------------------------------------------------------

define Package/luci-app-ledfancontrol/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ "$${PKG_UPGRADE}" = "1" ] && exit 0
if [ -x /etc/init.d/ledfancontrol ]; then
	/etc/init.d/ledfancontrol stop
	/etc/init.d/ledfancontrol disable
fi
[ -x /usr/libexec/ledfancontrol-daemon ] && /usr/libexec/ledfancontrol-daemon restore
exit 0
endef

define Package/luci-app-ledfancontrol/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
[ "$${PKG_UPGRADE}" = "1" ] && exit 0
# Written by uci-defaults on first install, never owned by the package, so the
# package manager leaves it behind unless it is removed here.
rm -f /etc/config/ledfancontrol
# State from this boot only; the daemon recreates what it needs on the next
# install. The defaults directory is only removed after prerm's restore used it.
rm -f /tmp/ledfancontrol-status.json
rm -rf /tmp/.ledfancontrol-defaults /tmp/.ledfancontrol-probe.*
# LuCI compiles the menu into these caches; without clearing them the removed
# entry can keep showing up.
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/* 2>/dev/null
# Restarting rpcd drops every LuCI session. One opened before the removal still
# carries the package's ACL in memory, so this is what logs it out instead of
# leaving the removed page reachable until the session times out.
if [ -x /etc/init.d/rpcd ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
#
# The line above is load bearing and must not be removed: OpenWrt's package
# scanner discovers package directories by grepping their Makefile for the
# literal text "call BuildPackage" - see GREP_STRING in include/scan.mk and
# the find|xargs grep next to it. Without it the package is silently skipped
# and "make package/luci-app-ledfancontrol/compile" fails with "No rule to
# make target".
#
# Note that the macro itself is *not* invoked here: luci.mk already calls
# BuildPackage for every entry in LUCI_BUILD_PACKAGES, which for this package
# is luci-app-ledfancontrol together with luci-i18n-ledfancontrol-zh-cn. The
# literal text above exists purely so that include/scan.mk can find the
# package directory.
