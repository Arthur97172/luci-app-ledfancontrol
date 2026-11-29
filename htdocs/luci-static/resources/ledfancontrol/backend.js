'use strict';
'require baseclass';
'require rpc';

/*
 * Backend descriptors for "LED & Fan Control".
 *
 * The view is not allowed to know anything about the hardware. Everything it
 * needs - which UCI config to edit, which init script to reload, which options
 * exist, what the effect vocabulary is, what the speed range and the
 * over-temperature trip point are - lives in a descriptor here, and the view
 * renders whatever the descriptor describes.
 *
 * There are three descriptors:
 *
 *   factory-pwm   the closed-source vendor daemon. It is what this package was
 *                 originally written against. See
 *                 docs/reverse-engineering/factory-pwm.md.
 *   sysfs         the kernel's own LED, hwmon and thermal classes, driven by
 *                 /usr/libexec/ledfancontrol-daemon. Unlike the other two this
 *                 one cannot be a constant: which LEDs exist, whether they are
 *                 multicolour, which hwmon device is the fan and which thermal
 *                 zones are readable are all properties of the board, so it is
 *                 *built* from what the rpcd plugin reports. See buildSysfs().
 *   none          nothing this page can drive was found. The view still
 *                 renders, but only to say so - better than a form that writes
 *                 settings nothing will ever read.
 *
 * Note what is *not* here: the paths of the daemons and of their status files.
 * Finding the hardware and reading its state are the device's business and live
 * in /usr/libexec/rpcd/ledfancontrol; this file only describes how to present
 * what that plugin reports.
 *
 * A descriptor's shape, for the view's benefit:
 *
 *   id, title                 identity, for the "found X" wording
 *   config, service           the UCI config to edit and the init script to reload
 *   sections.led / .fan       the section type each half lives in
 *   ...Key                    the option each setting is stored under
 *   ledModes, fanModes        [{ value, label }] - the vocabularies, per backend
 *   ledDeviceKey, ledDevices  which /sys/class/leds entry to drive (sysfs only)
 *   ledKeyTemplate            how a per-LED option name is built (sysfs only)
 *   hwmonKey, fanDevices      which hwmon device is the fan (sysfs only)
 *   colours, effects          [{ value, label, colour? }]
 *   brightness                { min, max, step, default }
 *   fan                       { minKey, manualKey, unit, ... } or null
 *   extraFields               [{ key, label, ... }] rendered as plain numbers
 *   sensors                   [{ key, label, unit }] for the status box
 */

/*
 * The vendor daemon's sensor keys, in the order they should be shown.
 *
 * These names are a hardcoded property of the closed-source binary - it emits
 * exactly wifi0_c / wifi1_c / wifi2_c / cpu_max_c / iot_c, and on hardware that
 * is not this router the first three simply come back missing. The view must
 * therefore render the keys that are actually present rather than this list;
 * the list only supplies the human label and the display order for the keys we
 * recognise, and anything unrecognised is shown under its raw name.
 */
var FACTORY_PWM_SENSORS = [
	{ key: 'wifi0_c',   label: _('Wi-Fi 0'), unit: '°C' },
	{ key: 'wifi1_c',   label: _('Wi-Fi 1'), unit: '°C' },
	{ key: 'wifi2_c',   label: _('Wi-Fi 2'), unit: '°C' },
	{ key: 'cpu_max_c', label: _('CPU max'), unit: '°C' },
	{ key: 'iot_c',     label: _('IoT'),     unit: '°C' }
];

var FACTORY_PWM = {
	id: 'factory-pwm',
	title: 'Factory PWM daemon',

	config: 'factory_pwm',
	service: 'factory-pwm',

	sensors: FACTORY_PWM_SENSORS,

	/* The two UCI sections the daemon reads, and the type each must carry. */
	sections: {
		led: 'factory_led',
		fan: 'factory_fan'
	},

	/*
	 * The option names those settings are stored under. The vendor binary
	 * opens the configuration by name, so these are its spelling and not ours
	 * to choose; the generic backend's differ, which is why the view reads
	 * them from here rather than spelling them out for every backend.
	 */
	ledModeKey:    'led_mode',
	ledColorKey:   'led_color',
	ledEffectKey:  'led_effect',
	brightnessKey: 'brightness',
	fanModeKey:    'fan_mode',

	/*
	 * The daemon has three LED modes, and its `auto` follows the WAN link
	 * state, the boot phases and the firmware upgrade phases.
	 */
	ledModes: [
		{ value: 'auto',   label: _('Automatic (follow WAN, boot and upgrade state)') },
		{ value: 'manual', label: _('Manual') },
		{ value: 'off',    label: _('Off') }
	],

	fanModes: [
		{ value: 'auto',   label: _('Automatic (multi-sensor thermal table)') },
		{ value: 'manual', label: _('Manual fixed speed') }
	],

	/* The vendor daemon drives the hardware itself; there is nothing to pick. */
	ledDeviceKey: null,
	ledDevices: [],
	hwmonKey: null,
	fanDevices: [],

	/*
	 * Colour vocabulary. Only the first three effects below actually use a
	 * colour; the rest ignore it, which is why the view hides the colour list
	 * unless one of those three is selected.
	 *
	 * blue_dim is deliberately absent: the daemon accepts it as an effect, not
	 * as a colour, so offering it in both lists would be two ways to say the
	 * same thing.
	 */
	colours: [
		{ value: 'blue',   label: _('Blue') },
		{ value: 'red',    label: _('Red') },
		{ value: 'green',  label: _('Green') },
		{ value: 'yellow', label: _('Yellow') },
		{ value: 'purple', label: _('Purple') },
		{ value: 'white',  label: _('White') }
	],

	/*
	 * Effects. `colour: true` marks the ones that are composed as
	 * "<colour>_<effect>"; the others stand alone and ignore the colour.
	 */
	effects: [
		{ value: 'on',               label: _('Solid on'),                                colour: true },
		{ value: 'blink',            label: _('Blinking'),                                colour: true },
		{ value: 'breath',           label: _('Breathing'),                               colour: true },
		{ value: 'rainbow',          label: _('Rainbow fade') },
		{ value: 'alternate_blink',  label: _('Factory red/blue alternating blink') },
		{ value: 'alternate_breath', label: _('Factory red/blue alternating breathing') },
		{ value: 'red_white_blink',  label: _('Factory red/white alternating blink') },
		{ value: 'red_2_blue',       label: _('Factory red to blue, red held longer') },
		{ value: 'red_1_blue',       label: _('Factory red to blue, equal timing') },
		{ value: 'blue_dim',         label: _('Factory dim blue') }
	],

	brightness: { min: 10, max: 100, step: 10, default: 100 },

	/*
	 * Fan limits. minRpm/maxRpm are the ends of the daemon's interpolation
	 * table; overtempC is the temperature at which it stops honouring
	 * manual_rpm and forces full speed. Both are properties of the vendor's
	 * thermal table, not universal constants, so the view reads them from here
	 * instead of spelling them out in its labels.
	 *
	 * `steps` is the set of values the daemon's table actually contains, which
	 * is not a uniform range - hence the explicit lists rather than a
	 * min/max/step triple. The automatic floor used to stop at 3000, which left
	 * the upper half of the table unreachable there; both lists now name the
	 * same eight speeds.
	 *
	 * The two defaults and the recommended value are named here rather than
	 * read off the front of those lists, because the daemon's loadConfig clamps
	 * min_rpm and manual_rpm to 1500 … 4700. Left positional, the page would
	 * preselect a value the daemon silently changes, and would recommend it.
	 */
	fan: {
		minKey: 'min_rpm',
		manualKey: 'manual_rpm',
		unit: 'RPM',
		min: 1500,
		max: 4700,
		steps: {
			min: [ 1500, 2000, 2500, 3000, 3500, 4000, 4500, 4700 ],
			manual: [ 1500, 2000, 2500, 3000, 3500, 4000, 4500, 4700 ]
		},
		defaultMin: 1500,
		defaultManual: 2500,
		recommendedMin: 1500,
		overtempC: 108,
		overtempHysteresisC: 4
	},

	extraFields: []
};

var NONE = {
	id: 'none',
	title: 'No supported backend',

	config: null,
	service: null,

	sections: { led: 'led', fan: 'fan' },

	/* Nothing renders, so nothing reads them; absent rather than wrong. */
	ledModeKey: null,
	ledColorKey: null,
	ledEffectKey: null,
	brightnessKey: null,
	fanModeKey: null,

	ledModes: [],
	fanModes: [],
	ledDeviceKey: null,
	ledDevices: [],
	hwmonKey: null,
	fanDevices: [],

	sensors: [],
	colours: [],
	effects: [],
	brightness: { min: 10, max: 100, step: 10, default: 100 },
	fan: null,
	extraFields: []
};

/* The six colours the sysfs backend knows how to mix, as channel intensities. */
var SYSFS_COLOURS = [
	{ value: 'blue',   label: _('Blue') },
	{ value: 'red',    label: _('Red') },
	{ value: 'green',  label: _('Green') },
	{ value: 'yellow', label: _('Yellow') },
	{ value: 'purple', label: _('Purple') },
	{ value: 'white',  label: _('White') }
];

/* thermal_zoneN -> N, so the zones list in board order rather than as text. */
function zoneIndex(name) {
	var m = /(\d+)\s*$/.exec(name || '');

	return m ? +m[1] : 0;
}

/*
 * The plain name of a trigger, with the brackets the kernel puts around the
 * current one removed.
 *
 * The capabilities reply copies the words of /sys/class/leds/<led>/trigger, and
 * the active trigger is spelled "[timer]" there. Comparing against "timer"
 * without stripping the brackets would only match while some *other* trigger
 * is active, which is exactly backwards.
 */
function triggerName(t) {
	return String(t || '').replace(/^\[|\]$/g, '');
}

/*
 * Group the three monochrome channels of one RGB LED into a single entry.
 *
 * An RGB indicator is often published by the kernel as three separate LEDs -
 * red:X, green:X and blue:X - even though the board drives them as one lamp.
 * Treated as three independent entries they can only take turns: `device`
 * names one LED, so a save applies one channel and leaves the other two as
 * they were, and a colour means nothing on a monochrome channel anyway.
 *
 * The synthetic `rgb:X` entry below makes the three channels one device whose
 * colour and brightness the daemon mixes across them. The individual channels
 * stay in the list, for anyone who wants to drive one by hand; choosing the
 * group is what reproduces the single RGB lamp.
 *
 * Only monochrome channels are grouped. A channel that already mixes its own
 * colour through multi_intensity has a different model, and writing its
 * brightness would not mean the same thing.
 */
function rgbGroups(leds) {
	var byName = {};
	var groups = [];
	var seen = {};

	leds.forEach(function(l) {
		byName[l.name] = l;
	});

	leds.forEach(function(l) {
		var m = /^red:(.+)$/.exec(l.name);
		var suffix, g, b, gTriggers, bTriggers;

		if (!m)
			return;

		suffix = m[1];
		g = byName['green:' + suffix];
		b = byName['blue:' + suffix];

		if (!g || !b || seen[suffix])
			return;

		if (l.multicolor || g.multicolor || b.multicolor)
			return;

		seen[suffix] = true;

		/*
		 * The triggers all three channels implement; a group can only use
		 * those. The group's own `triggers` is not consulted by the form so
		 * far, but reporting it keeps the entry the same shape as a LED's.
		 */
		gTriggers = (g.triggers || []).map(triggerName);
		bTriggers = (b.triggers || []).map(triggerName);

		groups.push({
			name: 'rgb:' + suffix,
			label: _('RGB group') + ' — ' + suffix,
			multicolor: true,
			rgb: [ l.name, g.name, b.name ],
			triggers: (l.triggers || []).map(triggerName).filter(function(t) {
				return gTriggers.indexOf(t) >= 0 && bTriggers.indexOf(t) >= 0;
			})
		});
	});

	return groups;
}

/*
 * Build the sysfs descriptor from what the device reported.
 *
 * Everything board-specific arrives in `caps` - the LED names, whether a LED
 * can mix colours, which hwmon device carries the fan, which thermal zones are
 * readable - and this function only decides how to present it. That split is
 * the whole point: on a board with a multicolour LED the colour list appears,
 * on one without it does not, and neither case needed a line of board-specific
 * code here.
 *
 * Returns null when there is nothing to drive, so that a capabilities reply
 * which is empty - or one the ACL refused - falls through to the unsupported
 * page instead of rendering a form with no fields in it.
 */
function buildSysfs(caps) {
	var leds = (caps && caps.leds) || [];
	var hwmon = (caps && caps.hwmon) || [];
	var thermal = (caps && caps.thermal) || [];

	var groups = rgbGroups(leds);
	var devices = groups.concat(leds);

	var fans = hwmon.filter(function(h) { return h.pwm; });
	var anyMulticolour = leds.some(function(l) { return l.multicolor; });
	var anyTimer = leds.some(function(l) {
		return (l.triggers || []).map(triggerName).indexOf('timer') >= 0;
	});

	if (!leds.length && !fans.length)
		return null;

	var effects = [ { value: 'on', label: _('Solid on'), colour: true } ];

	/*
	 * Blinking is the kernel's `timer` trigger, which not every LED implements;
	 * an RGB group does not need it, because the daemon switches its channels
	 * itself. The test is whether *any* device offers it rather than the
	 * selected one, because which LED is selected is not known until the form
	 * is filled in; a LED without it falls back to a steady light, and the
	 * status box reports what was actually applied.
	 */
	if (anyTimer || groups.length)
		effects.push({ value: 'blink', label: _('Blinking'), colour: true });

	var sensors = thermal.slice().sort(function(a, b) {
		return zoneIndex(a.zone) - zoneIndex(b.zone);
	}).map(function(z) {
		/* The kernel's own name for the zone, e.g. tsens_tz_sensor3. */
		return { key: z.zone, label: z.type || z.zone, unit: '°C' };
	});

	sensors.unshift({ key: 'hottest_c', label: _('Hottest sensor'), unit: '°C' });

	return {
		id: 'sysfs',
		title: 'Kernel sysfs (LED, hwmon, thermal)',

		config: 'ledfancontrol',
		service: 'ledfancontrol',

		sections: { led: 'led', fan: 'fan' },

		/*
		 * The generic daemon reads the same settings under shorter names -
		 * `mode`, `color`, `effect` - and both halves' mode lives in `mode`,
		 * in their own sections. Getting this wrong is not hypothetical: the
		 * view used to spell the vendor's names out for every backend, so on
		 * a sysfs board it wrote `fan_mode` while the daemon read `mode`, and
		 * the mode selector did nothing at all.
		 */
		ledModeKey:    'mode',
		ledColorKey:   'color',
		ledEffectKey:  'effect',
		brightnessKey: 'brightness',
		fanModeKey:    'mode',

		/*
		 * Auto mode hands the LED back to the kernel: the trigger and brightness
		 * it had when the system booted are restored, from a snapshot the daemon
		 * takes before it applies anything. That is the sensible default for
		 * indicator LEDs whose device tree already sets a default-state or a
		 * default trigger, and it keeps the daemon out of the way of whatever
		 * the kernel does with them afterwards.
		 */
		ledModes: [
			{ value: 'auto',   label: _('Automatic (kernel default)') },
			{ value: 'off',    label: _('Off') },
			{ value: 'manual', label: _('Manual') }
		],

		fanModes: [
			{ value: 'auto',   label: _('Automatic (thermal curve)') },
			{ value: 'manual', label: _('Manual fixed speed') }
		],

		ledDeviceKey: 'device',
		ledDevices: devices,

		/*
		 * The LED settings are stored per LED rather than once for the whole
		 * board: picking a different entry in the device list shows that LED's
		 * own mode, effect, colour and brightness, and saving one LED leaves
		 * every other LED's settings alone.
		 *
		 * The option name is built by formatting this with the transliterated
		 * LED name and the plain option name - `blue_status` + `mode`. The
		 * transliteration is not cosmetic: libuci accepts only [A-Za-z0-9_] in
		 * an option name and rejects the rest with "invalid character in name
		 * field", and every name the kernel publishes on the reference board
		 * has a colon or a hyphen in it (blue:status, green:lan-3, mt76-phy0).
		 * The view does the transliterating; the daemon applies the same rule
		 * with tr(1) when it reads the settings back.
		 *
		 * Left unset by the other descriptors, which have one LED or none and
		 * so store their settings under the plain names.
		 */
		ledKeyTemplate: '%s_%s',

		hwmonKey: fans.length ? 'hwmon' : null,
		fanDevices: fans,

		/*
		 * A colour only exists where a device can actually mix one: a
		 * multicolour LED, or one of the rgbGroups() built from three
		 * monochrome channels. The view narrows the option down to those
		 * devices, because the same board may also list a plain indicator
		 * whose colour would be ignored.
		 */
		colours: (anyMulticolour || groups.length) ? SYSFS_COLOURS : [],

		effects: effects,

		brightness: { min: 10, max: 100, step: 10, default: 100 },

		/*
		 * No RPM anywhere: this backend reports duty cycle. It reads a
		 * tachometer only when the hwmon device happens to expose one, and
		 * most do not - the reference board's tach is a bare GPIO that the
		 * kernel's fan driver is not wired to. Percent is what is actually
		 * controllable, so percent is what is offered.
		 *
		 * min doubles as the floor: the daemon clamps both modes to it, so a
		 * curve can never stop the fan, and neither can a manual setting. It
		 * starts at 10% rather than 20% so that a fan happy below a fifth of
		 * its range can be set there - but it is a real floor, not a
		 * suggestion, so choosing 10 lowers the curve's bottom and the manual
		 * minimum with it, and a fan that stalls below some duty will stall
		 * here too. The status box reports the duty actually written.
		 */
		fan: fans.length ? {
			minKey: 'min_pwm',
			manualKey: 'manual_pwm',
			unit: '%',
			min: 10,
			max: 100,
			step: 10,
			defaultMin: 30,
			defaultManual: 60,
			overtempC: 100
		} : null,

		/*
		 * The curve, exposed because it is the one thing here that is a real
		 * choice rather than a property of the board. Only shown for this
		 * backend: the vendor daemon's table is fixed in its binary.
		 */
		extraFields: fans.length ? [
			{
				key: 'min_temp',
				label: _('Curve start temperature'),
				description: _('At or below this temperature the fan runs at the minimum speed.'),
				min: 20, max: 90, step: 1, default: 50, unit: '°C'
			},
			{
				key: 'max_temp',
				label: _('Curve full-speed temperature'),
				description: _('At this temperature the fan reaches full speed, and stays there above it.'),
				min: 30, max: 110, step: 1, default: 90, unit: '°C'
			},
			{
				key: 'overtemp',
				label: _('Emergency temperature'),
				description: _('At or above this temperature the fan is forced to full speed regardless of the curve.'),
				min: 60, max: 120, step: 1, default: 100, unit: '°C'
			}
		] : [],

		sensors: sensors
	};
}

/*
 * Which constant descriptor serves which backend id.
 *
 * The ids are the ones the rpcd plugin reports; that plugin knows which
 * hardware is present, this table knows which hardware this page can drive. A
 * backend that is present but missing here is reported as unsupported rather
 * than silently ignored - see detect(). `sysfs` is absent because it is built
 * per device rather than declared.
 */
var DESCRIPTORS = {
	'factory-pwm': FACTORY_PWM
};

/*
 * Ask the device which backends it has.
 *
 * The probe lives in the rpcd plugin rather than here because deciding what
 * hardware is present is a question about the device, and because a backend
 * driving the kernel's own LED/PWM/hwmon/thermal classes has to enumerate them
 * - and rpcd's file ACL cannot express "whatever thermal zones this board
 * happens to have". One ubus object covers all of it.
 *
 * Neither call sets reject: true, so a failing ubus call resolves with null
 * instead of rejecting. That is deliberate: a device with no backend at all is
 * the ordinary case this page has to render, not an error worth a red
 * notification.
 */
var callBackends = rpc.declare({ object: 'ledfancontrol', method: 'backends' });
var callStatus = rpc.declare({ object: 'ledfancontrol', method: 'status' });
var callCapabilities = rpc.declare({ object: 'ledfancontrol', method: 'capabilities' });

function known(id) {
	return id === 'sysfs' || !!DESCRIPTORS[id];
}

/*
 * Decide which descriptor applies.
 *
 * Resolves to { descriptor, available }: the descriptor to render with (NONE
 * when there is nothing this page can drive) and the raw list of ids the
 * device reported, so the view can tell "no hardware" apart from "hardware
 * this version of the page does not know about".
 *
 * `active` is the device's own choice of which backend to use. With two
 * backends present, which one wins is hardware policy - the vendor daemon owns
 * the PWM channel, so a generic backend must not fight it - and policy belongs
 * on the device. If this page has no descriptor for the active id, fall back to
 * the first available id it does understand, and only then give up.
 *
 * The capabilities round trip is made only when the sysfs backend is the one
 * being used, so a board running the vendor daemon pays for one ubus call, not
 * two.
 */
function detect() {
	return callBackends().then(function(res) {
		var available = (res && res.available) || [];
		var wanted = (res && res.active) || '';

		if (!known(wanted)) {
			wanted = '';

			for (var i = 0; i < available.length; i++) {
				if (known(available[i])) {
					wanted = available[i];
					break;
				}
			}
		}

		if (!wanted)
			return { descriptor: NONE, available: available };

		if (wanted !== 'sysfs')
			return { descriptor: DESCRIPTORS[wanted], available: available };

		return callCapabilities().then(function(caps) {
			return {
				descriptor: buildSysfs(caps) || NONE,
				available: available,
				capabilities: caps
			};
		});
	}).catch(function() {
		return { descriptor: NONE, available: [] };
	});
}

/*
 * The active backend's status document, or null when it has not published one
 * yet. The plugin relays the document verbatim, so what arrives here is exactly
 * what the daemon wrote - numbers still numbers.
 */
function status() {
	return callStatus().then(function(res) {
		return res || null;
	}).catch(function() {
		return null;
	});
}

/*
 * Turn the status document's `sensors` object into an ordered list of
 * { label, value } for display.
 *
 * Only keys the descriptor knows get a friendly label; any other key is still
 * shown, under its own name, because a backend that grows a sensor should not
 * become invisible. Keys with a null or undefined value are dropped - the
 * daemon omits unreachable sensors, and "Wi-Fi 2: --" is noise, not
 * information.
 *
 * The labels in the descriptor are already translated: each one is wrapped in
 * a gettext call at the point of definition rather than translated here,
 * because that is the only spelling the translation template extractor
 * understands. The labels for the sysfs backend's zones are the exception -
 * they are the kernel's own names for the sensors, which are not translatable
 * and are shown as they are.
 */
function sensors(desc, st) {
	var raw = (st && st.sensors) || {};
	var out = [];
	var seen = {};

	(desc.sensors || []).forEach(function(s) {
		var v = raw[s.key];

		seen[s.key] = true;

		if (v !== null && v !== undefined)
			out.push({ label: s.label, value: v, unit: s.unit || '' });
	});

	Object.keys(raw).forEach(function(k) {
		var v = raw[k];

		if (seen[k] || v === null || v === undefined)
			return;

		/*
		 * `errors` is a list of per-sensor failure strings rather than a
		 * reading; showing it among the temperatures would be misleading, so
		 * it is left to the caller to render separately.
		 */
		if (k === 'errors')
			return;

		out.push({ label: k, value: v, unit: '' });
	});

	return out;
}

return baseclass.extend({
	detect: detect,
	status: status,
	sensors: sensors,

	FACTORY_PWM: FACTORY_PWM,
	NONE: NONE
});
