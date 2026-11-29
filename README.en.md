# luci-app-ledfancontrol

[简体中文](README.md) | **English**

A LuCI app for OpenWrt / ImmortalWrt, called **LED & Fan Control** in English and
**灯光与风扇** in Simplified Chinese, that controls the **system RGB LED** and
the **cooling fan** from a single page under the *System* menu.

* Based on LuCI 2 (client-side JavaScript); there is no Lua CBI view.
* The interface is English; Simplified Chinese ships in the separate
  `luci-i18n-ledfancontrol-zh-cn` package.
* The frontend only edits configuration, reloads the service and displays
  status. The hardware is driven by a **backend**.
* There are **two** backends, and whichever is installed is the one used: the
  vendor's closed-source `factory-pwm` daemon, and a generic one that drives the
  kernel's own LED, hwmon and thermal interfaces. With neither present the page
  says so, rather than offering a form that saves nothing.

## Installation

Prebuilt packages are on the
[Releases](https://github.com/Arthur97172/luci-app-ledfancontrol/releases) page.

OpenWrt 24.10:

```sh
opkg install luci-app-ledfancontrol_*.ipk
# the Chinese interface needs the translation package as well
opkg install luci-i18n-ledfancontrol-zh-cn_*.ipk
```

OpenWrt 25.12:

```sh
apk add --allow-untrusted luci-app-ledfancontrol-*.apk
# the Chinese interface needs the translation package as well
apk add --allow-untrusted luci-i18n-ledfancontrol-zh-cn-*.apk
```

### Building from source

```sh
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a
git clone https://github.com/Arthur97172/luci-app-ledfancontrol.git package/luci-app-ledfancontrol
make menuconfig   # LuCI → Applications → luci-app-ledfancontrol
make package/luci-app-ledfancontrol/compile V=s
```

This produces both `luci-app-ledfancontrol` and
`luci-i18n-ledfancontrol-zh-cn`. Both `.ipk` (opkg) and `.apk`
(apk-openssl, OpenWrt 25.12+) are supported.

### Uninstalling

```sh
# OpenWrt 25.12
apk del luci-app-ledfancontrol luci-i18n-ledfancontrol-zh-cn

# OpenWrt 24.10
opkg remove luci-app-ledfancontrol luci-i18n-ledfancontrol-zh-cn
```

Removal stops and disables the daemon, then cleans up before the package files
are deleted:

* Every LED goes back to the kernel state recorded at the start of this boot,
  and the fan's `pwm1` and `pwm1_enable` go back to the values the daemon found
  when it first took over. The LED snapshot records every writable attribute of
  each LED, not just the ones this app writes: a trigger's own parameters (the
  netdev trigger's `device_name` and `link`, the timer's `delay_on` and
  `delay_off`, a multicolor LED's `multi_intensity`) are saved along with it, so
  a router with a different set of LEDs is restored completely too. The
  snapshots describe this boot only (they live in `/tmp`); if the daemon never
  ran since boot — with the vendor `factory-pwm` backend in charge, for instance
  — nothing is touched, because nothing was changed. The restore only uses the
  kernel's LED and hwmon interfaces, so it does not depend on the router model
  or the OpenWrt version.
* `/etc/config/ledfancontrol` is deleted. It is created by uci-defaults on the
  first install and is not a package file, so the package manager would
  otherwise leave it behind for the next install to reuse.
* The LuCI menu cache is cleared and rpcd is restarted. A browser session
  opened before the removal has this page's ACL cached at login time, so
  deleting `acl.d` alone would not revoke it; restarting rpcd logs those
  sessions out, so the next visit asks for a fresh login and the removed page
  no longer appears.
* Upgrades are unaffected: only a real removal (`apk del` / `opkg remove`)
  triggers the cleanup, and upgrades keep both the configuration and the
  hardware state.

`/etc/config/factory_pwm` is left alone — it belongs to the vendor `factory-pwm`
package, not to this one.

## How it works

The app has five parts:

| Component | Path | Role |
| --- | --- | --- |
| LuCI view | `htdocs/luci-static/resources/view/ledfancontrol.js` | Renders the form and the live status; contains **no hardware knowledge** |
| Backend descriptor | `htdocs/luci-static/resources/ledfancontrol/backend.js` | Describes "which backend, which config, which options, which effects, what speed range" |
| rpcd plugin | `root/usr/libexec/rpcd/ledfancontrol` | Probes for a usable backend, enumerates what the kernel exposes, and relays the status document over ubus |
| Generic backend | `root/usr/libexec/ledfancontrol-daemon` + `root/etc/init.d/ledfancontrol` | Drives the kernel's LED class, the fan's hwmon `pwm1` and the thermal zones |
| Vendor backend | `/usr/bin/factory-pwm`, `/etc/init.d/factory-pwm` | Drives the RGB LED's raw PWM channels and the fan's hwmon `pwm1` plus GPIO tachometer |

The frontend **never touches the hardware**, and it does not read the
filesystem either. It does three things: reads and writes the UCI configuration
named by the descriptor; on *Save & Apply* commits it, which runs
`reload_config` and so fires the procd reload trigger each init script declares
(`service_triggers`), making the change take effect without a reboot; and every
3 seconds calls `ledfancontrol.status` over ubus and renders the document that
comes back.

### The two backends

| | `factory-pwm` | `sysfs` (generic) |
| --- | --- | --- |
| Driven by | the vendor's closed-source binary | `ledfancontrol-daemon` (this package, POSIX shell) |
| Configuration | `/etc/config/factory_pwm` | `/etc/config/ledfancontrol` |
| Lighting | writes the duty cycle of `/sys/class/pwm/pwmchip0/pwm{0,1,2}` directly | the kernel LED class: `trigger` / `brightness` / `multi_intensity` |
| Effects | ten, including breathing, rainbow and the factory red/blue alternation | solid on, blinking (the kernel `timer` trigger) |
| Fan | the vendor's 11-state multi-sensor thermal table | a linear curve with configurable endpoints; a kernel cooling map only acts as a backstop |
| Speed | yes, from a GPIO tachometer | no; duty cycle is reported instead |
| Sensors | Wi-Fi 0/1/2 and the CPU maximum | every thermal zone plus hwmon temperatures |

**The two never drive the same PWM channel.** The vendor daemon owns the
hardware when it is installed, so the rpcd plugin puts `factory-pwm` first when
it probes and `/etc/init.d/ledfancontrol` applies the same test in
`start_service` before starting the generic daemon. The two rules are kept
identical on purpose: if they ever disagreed, the page and the hardware would
have different ideas about who is in charge.

### Why the descriptor is split out

The view is **not allowed** to name the config, the init script, the status
source, the sensor keys, the effect vocabulary, the speed range or the
over-temperature trip point — all of it comes from `backend.js`, and so do the
two backends' differing option names (the vendor's `led_mode` / `led_color`, the
generic one's `mode` / `color`). `factory-pwm`'s descriptor is a constant,
`sysfs`'s is **not**: which LEDs exist, whether one of them can mix colours,
which hwmon device is the fan and which thermal zones are readable are all
properties of the board, so it is *built* per device at page load
(`buildSysfs()` in `backend.js`), out of the rpcd plugin's `capabilities` method.

The generic backend's LED settings go one step further: they are stored **per
LED**, not once for the board. The descriptor's `ledKeyTemplate` (`'%s_%s'`)
says an option name is built from the LED's name and the plain option name, and
the view binds the four fields — control mode, manual effect, brightness and
manual colour — to whichever LED is selected: pick another LED and the four
fields show that LED's values, and saving one LED leaves every other LED's
settings untouched. The vendor backend has no LED to pick (it owns its PWM
channels outright) and carries no template, so its behaviour is unchanged.

At load time the view asks the device which backends exist:

| Probe result | What the page shows |
| --- | --- |
| `factory-pwm` or `sysfs` found | the normal form plus the live status |
| a backend this page has no descriptor for | "this version of the page has no support for it" |
| nothing at all | "no supported backend was found", and **no form** |

The last row is deliberate: a form that saves settings nothing will ever read is
worse than no form, because it looks like it worked.

### Why the probe lives on the device

The kernel's LED/PWM/hwmon/thermal indices differ from board to board, and a
backend has to *enumerate* them. rpcd's file ACL is a fixed list of literal
paths and cannot express a glob, so the enumeration has to live in the rpcd
plugin — which keeps the ACL to a single object grant no matter how many files a
backend ends up touching, and removes the page's filesystem access entirely.

## The generic (sysfs) backend

It drives the interfaces the kernel already publishes rather than building a PWM
engine of its own:

* **LED**: `/sys/class/leds/<name>/` — `trigger`, `brightness`, `delay_on/off`
  and, on multicolour LEDs, `multi_intensity`. The channel order is taken from
  the LED's own `multi_index` (some parts are "blue green red" rather than "red
  green blue") instead of being assumed to be RGB.
* **Fan**: `/sys/class/hwmon/<n>/` — `pwm1` and `pwm1_enable`.
* **Thermal**: `/sys/class/thermal/thermal_zone*/temp` and hwmon `temp*_input`.
  Channels the driver has flagged as faulty (`temp*_fault` non-zero) are
  **skipped**: an unconnected thermal diode reads the top of its range, and
  taken at face value that pins the fan at full speed.

### hwmon devices are matched by name, never by index

`/sys/class/hwmon/hwmonN` is numbered in **probe order**: the same fan is
`hwmon0` on one boot and `hwmon2` on the next, and a single driver failing to
probe shifts every later device by one. Matching on the name the driver reports
is the only stable handle, so the configuration stores the name (`pwmfan`)
rather than an index.

### Automatic mode is driven here, with the kernel as a backstop

Earlier versions handed the fan to the kernel's thermal governor as soon as some
thermal zone bound it as a cooling device
(`/sys/class/thermal/thermal_zone*/cdev*`): the daemon wrote `pwm1_enable=2` and
stopped touching `pwm1`. That was wrong. The values of `pwm1_enable` only select
the power state of the PWM and of the regulator (0–3 are their on/off
combinations); they are not a userspace-versus-kernel ownership switch, and the
governor never consults them. The result was a daemon that had stepped aside
while the fan followed the kernel's cooling levels, with the page's "minimum
speed in automatic mode" and the curve endpoints silently doing nothing.

The automatic mode is now driven by the userspace curve. The kernel's cooling
map still stays as a backstop: it is not bound by `pwm1_enable` and will still
write `pwm1` when a thermal zone crosses a trip point, so the daemon reads
`pwm1` back every cycle and rewrites its own value if it finds it changed. A
board that would rather let the kernel own the fan can set
`option kernel_governor '1'` in `/etc/config/ledfancontrol`, in which case the
daemon only reports. The status document's `fan_owner` field says who is driving
the fan (`daemon`, `kernel` or `none`).

The curve runs at `min_pwm` up to `min_temp`, rises linearly to 100% at
`max_temp`, and is pinned to 100% at or above `overtemp`.

### `min_pwm` is the floor for both modes

A manual value below `min_pwm` is raised to it. A fan driven too slowly stalls,
and some fans never restart from a stall, so the setting is overridden rather
than obeyed. The status document reports the value that was **actually written**,
which is how a raised setting becomes visible instead of silent.

### What this backend cannot do

Honestly:

* **No breathing, no rainbow, no factory alternation.** The kernel LED class
  does not fade; the `timer` trigger only produces a square wave. Real breathing
  means writing duty cycles frame by frame in software, which is not a job for
  shell.
* **It does not touch the raw PWM channels.** The reference board's RGB LED is
  not a kernel LED; it is the vendor daemon writing
  `/sys/class/pwm/pwmchip0/pwm{0,1,2}` directly. The generic backend does not
  claim those channels — that is precisely the "two backends fighting" case.
  **So on the reference board its lighting half does nothing at all**; its value
  is on other boards.
* **Usually no RPM.** Most hwmon fan devices expose no `fan1_input`, and the
  reference board's tachometer is a bare GPIO that the kernel's pwm-fan driver is
  not wired to. Duty cycle is what is reported.

## Dependencies

* `luci-base` — build-time dependency.
* **the vendor backend** (`/usr/bin/factory-pwm`) — optional, and not part of
  the official feeds. When installed it is preferred; when not, the generic
  backend is used.

Neither backend adds a dependency of its own: the rpcd plugin and the generic
daemon are POSIX shell using `jshn.sh` from `ubox` and `/lib/functions.sh`,
both part of the base system on every release. The package stays
`Architecture: all`.

## UCI configuration

The vendor backend reads `/etc/config/factory_pwm`:

```uci
config factory_led 'led'
	option led_mode 'auto'      # auto | manual | off
	option led_color 'blue'     # blue | red | green | yellow | purple | white
	option led_effect 'on'      # see the table below
	option brightness '100'     # 10..100 in steps of 10

config factory_fan 'fan'
	option fan_mode 'auto'      # auto | manual
	option min_rpm '1500'       # floor in automatic mode
	option manual_rpm '2500'    # target in manual mode
```

With `led_mode` set to `auto`, the LED follows the WAN link state, the boot
phases and the firmware upgrade phases, driven by the backend together with
`/etc/hotplug.d/iface/99-factory-pwm-led` and `/etc/diag.sh`. `led_color` is
only shown for the three effects that actually use a colour (solid on,
blinking, breathing).

> The vendor backend's full behaviour specification — every option's values, the
> ten effects, the fan's thermal table, the status file and the socket protocol
> — is in
> [`docs/reverse-engineering/factory-pwm.md`](docs/reverse-engineering/factory-pwm.md).

> **About the configuration name**: the vendor backend's UCI configuration is
> still called `factory_pwm` rather than `ledfancontrol`, because the backend
> binary opens `/etc/config/factory_pwm` by name. Renaming it would silently
> detach the UI from the daemon.

The generic backend reads `/etc/config/ledfancontrol`:

```uci
config led 'led'
	option device 'blue:status'        # the LED being edited/reported (or rgb:system), empty = leave it alone

	option blue_status_mode 'off'      # that LED's own four settings
	option blue_status_effect 'on'
	option blue_status_color 'blue'    # only where the LED has multi_intensity
	option blue_status_brightness '40'

	option green_status_mode 'manual'  # settings of its own, so it is driven too
	option green_status_effect 'blink'
	option green_status_brightness '100'

	option rgb_system_mode 'manual'    # three mono LEDs driven as one RGB LED
	option rgb_system_effect 'on'
	option rgb_system_color 'white'
	option rgb_system_brightness '60'

	option mode 'auto'                 # the old global value, kept as a fallback

config fan 'fan'
	option mode 'auto'          # auto | manual
	option hwmon 'pwmfan'       # the driver's name, not an hwmon index
	option min_pwm '30'         # the floor, applied in both modes
	option manual_pwm '60'      # the manual target
	option min_temp '50'        # where the curve starts
	option max_temp '90'        # where the curve reaches full speed
	option overtemp '100'       # emergency full speed
```

`device` defaults to empty: the daemon then touches nothing rather than guessing
which LED is meant. The page lists the names the kernel actually has, for the
user to choose from.

**The LED settings are stored per LED.** An option name is the LED's name plus
`_` plus the plain option name, and the LED name is transliterated first: every
character outside `[A-Za-z0-9_]` becomes `_`. That step is not cosmetic —
libuci's name grammar allows only `[A-Za-z0-9_]`, and every name the kernel
publishes on the reference board has a colon or a hyphen in it:

| LED name | option prefix |
| --- | --- |
| `blue:status` | `blue_status` |
| `green:lan-3` | `green_lan_3` |
| `mt76-phy0` | `mt76_phy0` |

**Values are unrestricted**, which is why `option device 'blue:status'` has
always worked; only *names* need transliterating. The daemon does the same thing
with `tr -c 'A-Za-z0-9_' '_'`, and the two rules must not drift: a name spelled
differently would leave the daemon reading an option the page never wrote, which
looks exactly like the setting being ignored.

Reads walk a three-step fallback:

1. `<led>_mode` — what the page wrote for this LED;
2. `mode` — the global value from before this change, still honoured;
3. `auto` — the built-in default.

So an existing configuration needs no migration, and an LED that has not been
given settings of its own **inherits** the global ones — which is why the value
the page shows and the value the daemon applies are the same one.

### RGB groups: how three mono LEDs mix

The system LED on many boards is not a real RGB LED but three monochrome ones,
each with nothing but on and off. One of them can only show its own colour; a
white or yellow light means lighting several at once. The page recognises the
pattern: when `red:<suffix>`, `green:<suffix>` and `blue:<suffix>` all exist and
none of them is multicolour (no `multi_intensity`), it treats them as one
synthetic device `rgb:<suffix>`, switched by a checkbox labelled
"RGB light group" at the top of the System RGB LED tab.

With the box clear, the LED dropdown lists the individual mono LEDs and decides
only **which one the rows below edit**: on save the daemon drives **every LED
that has settings of its own**. Set blue to manual steady 80 %, green to manual
blinking 50 % and red to off, saving each once, and all three take effect
together — green blinking on top of blue, red dark. Each LED keeps its own mode
(automatic/off/manual), effect and brightness; automatic restores the kernel
state from boot, off really switches it off. A mono LED that has **never had any
setting saved** is left alone, so whatever the kernel is doing with it (an
`mmc0::` activity trigger, say) keeps happening.

With the box ticked the dropdown is hidden, the four rows edit the group's own
settings (`rgb_<prefix>_*`), a colour row appears, and the saved `device`
becomes `rgb:<suffix>`; clearing the box again returns to the LED selected
before, and the three channels then each apply their own settings. While the box
is ticked those three channels' own settings are dormant — the group writes them
— but any other LED with settings of its own keeps being driven. The checkbox
stores nothing itself — it is a view of whether `device` equals `rgb:<suffix>`.

Driving the group makes the daemon drive all three, writing a separate
`brightness` per channel for the chosen colour:

| Colour | Red | Green | Blue |
| --- | --- | --- | --- |
| `white` | 255 | 255 | 255 |
| `red` | 255 | 0 | 0 |
| `green` | 0 | 255 | 0 |
| `blue` | 0 | 0 | 255 |
| `yellow` | 255 | 255 | 0 |
| `purple` | 255 | 0 | 255 |

Each LED's `brightness` is `max_brightness × brightness% × channel intensity`,
and a channel the colour leaves dark is switched off outright (`trigger` set to
`none`, `brightness` to 0): a blinking channel that is "off" for half of every
cycle would still contribute to the mixture, tinting white with red or blue. The
mixing is therefore not done by the kernel — it is three LEDs at three different
brightnesses seen as one. That is also why the colour row only appears for
devices that can mix: a multicolour LED, or a group.

Blinking is switched by the daemon too for a group: all active channels are
written bright and dark together, and the kernel's `timer` trigger is not used.
The reason is practical — each LED has its own kernel timer, and on the
reference board the three measured phases did not agree (a "white blink" showed
red, then cyan, then white). A single LED still uses the kernel trigger; it has
only one colour, so the phase does not matter there.

The synthetic name is not a kernel LED; it exists only in the page and the
configuration. Its settings are stored like any other LED's, under the prefix the
transliteration gives, `rgb_system`.

### `auto` restores the kernel's state from boot

`auto` means handing the LED back to the kernel, and the only state this daemon
can honestly restore is the one the kernel itself left at boot. So before it
writes anything — on the first start after each boot — it records every writable
attribute of every writable LED (the `trigger` plus its parameters, such as
`delay_on`/`delay_off`, `device_name`, `link` and `multi_intensity`) in
`/tmp/.ledfancontrol-defaults/leds/<name>/`; `auto` then restores that snapshot:
the trigger first, then its parameters, and brightness last. The snapshot only
fills in missing entries, so an ordinary restart (every Save & Apply restarts the
daemon) never mistakes the daemon's own settings for "defaults". With no snapshot
it writes nothing rather than inventing a state.

The earlier implementation guessed instead: it picked the first trigger in the
list that was neither `none` nor the current one, and set brightness to maximum.
On a board whose LEDs have no default trigger (the reference board is one — the
device tree has `blue:system` on, `green`/`red` off, and no
`linux,default-trigger`), that meant `auto` *introduced* blinking; and because
the current value was excluded from the choice, every restart flipped between
`timer` and `heartbeat`. That is why the three LEDs in `auto` looked like they
were alternating colours: each was blinking to its own timer, with no phase
shared between them.


## LED effects (vendor backend)

| `led_effect` | Label | Behaviour |
| --- | --- | --- |
| `on` | Solid on | Steady light in the selected colour |
| `blink` | Blinking | Blinks in the selected colour |
| `breath` | Breathing | Breathes in the selected colour |
| `rainbow` | Rainbow fade | Cycles through the hue wheel |
| `alternate_blink` | Factory red/blue alternating blink | Factory red/blue alternating blink |
| `alternate_breath` | Factory red/blue alternating breathing | Factory red/blue alternating breathing |
| `red_white_blink` | Factory red/white alternating blink | Factory red/white alternating blink |
| `red_2_blue` | Factory red to blue, red held longer | Factory red-to-blue, red held longer |
| `red_1_blue` | Factory red to blue, equal timing | Factory red-to-blue, equal timing |
| `blue_dim` | Factory dim blue | Factory dim blue |

The generic backend offers only *solid on* and *blinking*.

## Fan

Vendor backend:

* **Automatic**: uses the factory multi-sensor thermal table, reading the
  Wi-Fi 0/1/2 and CPU temperatures to pick a speed, with the floor given by
  `min_rpm`.
* **Manual**: a fixed `manual_rpm`; the backend still keeps the forced
  full-speed protection above 108 °C.
* The speed range is 1500–4700 RPM, and the measured speed comes from the GPIO
  tachometer.

Generic backend:

* **Automatic**: a linear curve, driven by the daemon (a kernel cooling map is
  only a backstop).
* **Manual**: a fixed duty cycle, raised to `min_pwm` if set below it.
* Reports a duty cycle percentage, not a speed.

The "108 °C", "1500–4700 RPM" and "50–90 °C" on the page come from the
descriptor rather than being constants written into the labels.

> **Note**: the vendor's `fan_mode` has no usable `off` — the backend parses it
> and then does nothing. It is therefore not offered in the interface.

## Live status

Both backends rewrite a status document every second or two
(`/tmp/factory-pwm-status.json` and `/tmp/ledfancontrol-status.json`), and the
rpcd plugin relays the active backend's copy verbatim:

```json
{
  "updated": "2026-10-14T15:23:25Z",
  "led": "blue_on",
  "led_mode": "auto",
  "brightness_percent": 100,
  "thermal_state": 0,
  "fan_mode": "auto",
  "target_rpm": 1500,
  "measured_rpm": 2003,
  "fan_pwm_0_255": 77,
  "sensors": { "wifi0_c": 50, "wifi1_c": 59, "wifi2_c": 55, "cpu_max_c": 49 }
}
```

The document is passed through byte for byte rather than parsed and rebuilt,
because jshn has no notion of a JSON number and would hand the daemon's readings
back as strings.

**Sensors are rendered dynamically.** The keys in `sensors` are chosen by the
backend and are all `omitempty` — a sensor that cannot be read is simply absent.
The page renders the keys that are actually present rather than enumerating
`wifi0_c/wifi1_c/wifi2_c`. The descriptor only supplies a human-readable name
for the keys it recognises; an unrecognised key is still shown, under its own
name. A backend that grows a sensor therefore needs no change here.

**The fan caption is assembled from whichever fields the document carries.** The
vendor backend has a tachometer and reports RPM; the generic one has none and
reports the duty cycle it wrote. Rendering "0 RPM" for a backend that never
claimed to know the speed would be worse than not showing a speed.

**When several LEDs are driven, the document carries a `leds` list.** With the
RGB group switched off and settings saved for several mono LEDs, no single
`led`/`brightness_percent` pair describes the lighting, so the daemon lists each
LED it drove — name, mode, effect and effective brightness. The page then draws
the Lighting bar for the **brightest** of them and captions it one clause per
LED, e.g. `blue:system Solid on 80% · green:system Blinking 50% · red:system
Off`. When only one light is driven — a single LED, or the RGB group with no
other LED configured — the document is exactly what it always was, so older
pages keep working.

**The page draws it as bars.** Lighting uses the effective brightness and the fan
the duty cycle, each with a progress bar and a caption. Temperature's hottest
reading gets a bar of its own beside lighting and fan, and the remaining sensors
are a list instead: one line per sensor, with the kernel's name for the zone on
the left, a thin bar mapping the reading onto 0–100 °C in the middle and the
reading on the right; a row's bar turns amber at 60 °C and red at 80 °C. All
of it sits in a "Live status" tab and is refreshed every 3 seconds, including
while another tab is selected.

**The brightness reported is the effective one, not the configured one.**
`brightness_percent` is the LED's actual brightness as a percentage of its own
maximum, derived from the value the daemon really wrote to `brightness`. On an
indicator whose `max_brightness` is 1 — eight of the nine on the reference board
— 10% and 100% write the same brightness, so it reads 100% there: echoing the
configured value back would report a number that means nothing, claiming
"brightness 40%" for an indicator sitting at full. It is the same rule the fan's
duty cycle already follows.

## License

GPL-3.0-only, see [LICENSE](LICENSE).
