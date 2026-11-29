'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require ledfancontrol.backend as backend';

/*
 * LuCI 2 view for "LED & Fan Control" - the RGB status LED and the cooling fan.
 *
 * Almost nothing happens here. The hardware is driven by a backend: either the
 * vendor's factory-pwm daemon, or the generic one that drives the kernel's own
 * LED, hwmon and thermal classes. This view only does three things:
 *
 *   - edit the UCI configuration that backend reads,
 *   - commit it, which restarts the backend through its procd reload trigger,
 *   - render the status document the backend publishes, as a live status tab.
 *
 * Which backend, which config, which options exist at all, which effect
 * vocabulary and which speed range apply are all decided in
 * ledfancontrol/backend.js. This file must not name any of them, so that a
 * third backend can be added without touching the view.
 *
 * That is why every option list below is built by iterating the descriptor
 * rather than by writing values out: a board with a multicolour LED gets a
 * colour list and a board without one does not, without a single conditional
 * here that mentions LEDs.
 *
 * One thing here is more than rendering: the four LED settings are stored per
 * LED, so that configuring one indicator does not overwrite another's settings,
 * and the fields have to follow the LED chosen in the dropdown. CBI has no
 * built-in way to do that - an option's name is fixed - so the four options get
 * their load/write/remove replaced with ones that resolve the name from the
 * selected LED. See ledBind() and ledSwitch().
 */

var STATUS_INTERVAL = 3;

/*
 * Status bars.
 *
 * How bright the LED is and how hard the fan is working are each drawn as a
 * labelled bar. The temperature is a list of thin bars, one per sensor: a board
 * can have a dozen thermal zones, and stacking full-width bars for them would
 * bury the two settings the page exists for. Every reading reduces to a
 * percentage of 100, so one fill shape serves them all; the metric name and
 * tone only pick the colour, through the stylesheet added in
 * addSectionSpacing().
 *
 * The bar is plain elements rather than a native <progress>, whose appearance
 * the themes style inconsistently, and it carries the ARIA progressbar role so
 * it still describes itself to assistive technology.
 */
function pct(value) {
	var n = Number(value);

	if (!isFinite(n))
		return 0;

	return Math.max(0, Math.min(100, Math.round(n)));
}

function sensorValue(sensor) {
	var n = Number(sensor.value);

	return (isFinite(n) ? Math.round(n) : sensor.value) +
		(sensor.unit ? ' ' + sensor.unit : '');
}

function toneOf(value) {
	var n = Number(value);

	if (!isFinite(n))
		return 'ok';

	return n >= 80 ? 'hot' : (n >= 60 ? 'warm' : 'ok');
}

function metric(name, label, percent, value, hint, tone) {
	var children = [
		E('div', { 'class': 'lfc-head' }, [
			E('span', { 'class': 'lfc-label' }, label),
			E('span', { 'class': 'lfc-value' }, value)
		]),
		E('div', {
			'class': 'lfc-track',
			'role': 'progressbar',
			'aria-label': label,
			'aria-valuemin': '0',
			'aria-valuemax': '100',
			'aria-valuenow': String(percent)
		}, E('div', { 'class': 'lfc-fill', 'style': 'width:' + percent + '%' }))
	];

	if (hint)
		children.push(E('div', { 'class': 'lfc-hint' }, hint));

	return E('div', { 'class': 'lfc-metric', 'data-metric': name, 'data-tone': tone }, children);
}

/*
 * One sensor, one line: the kernel's name for the zone on the left, a thin bar
 * in the middle and the reading on the right. The label column has a fixed
 * width so the bars of consecutive rows line up.
 */
function tempRow(sensor) {
	var percent = pct(sensor.value);

	return E('div', { 'class': 'lfc-row', 'data-tone': toneOf(sensor.value) }, [
		E('span', { 'class': 'lfc-row-label' }, sensor.label),
		E('div', {
			'class': 'lfc-track',
			'role': 'progressbar',
			'aria-label': sensor.label,
			'aria-valuemin': '0',
			'aria-valuemax': '100',
			'aria-valuenow': String(percent)
		}, E('div', { 'class': 'lfc-fill', 'style': 'width:' + percent + '%' })),
		E('span', { 'class': 'lfc-row-value' }, sensorValue(sensor))
	]);
}

function tempList(sensors) {
	var children = [ E('div', { 'class': 'lfc-group-title' }, _('Temperature')) ];

	if (sensors.length)
		children.push(E('div', { 'class': 'lfc-rows' }, sensors.map(tempRow)));
	else
		children.push(E('div', { 'class': 'lfc-hint' }, _('No readable sensors.')));

	return E('div', { 'class': 'lfc-temps' }, children);
}

function fill(node, children) {
	while (node.firstChild)
		node.removeChild(node.firstChild);

	children.forEach(function(child) {
		if (child != null)
			node.appendChild(child);
	});
}

/*
 * Render the backend's status document.
 *
 * Built as DOM rather than as an HTML string: most of what goes into it is the
 * device's own vocabulary - the backend's mode names, the kernel's sensor names
 * - and textContent keeps any of it from being read as markup.
 */
function renderStatus(desc, st) {
	var e = document.getElementById('ledfancontrol_status');

	if (!e)
		return;

	/*
	 * An empty document means the backend has not published anything yet. The
	 * test is emptiness rather than a null check because the plugin answers
	 * with an empty object, not with null, when the status file is missing or
	 * was caught mid-write - and it is deliberately not a check for any one key
	 * such as `updated`, so that a backend which reports a different set of
	 * fields still renders.
	 */
	if (!st || Object.keys(st).length === 0) {
		fill(e, [E('em', {}, _('The backend has not reported a status yet.'))]);
		return;
	}

	/* Lighting: the percentage is the bar, the LEDs driving it the caption. */
	var ledPercent = st.brightness_percent;
	var ledHint = [st.led, st.led_mode].filter(function(v) {
		return v !== null && v !== undefined && v !== '';
	}).join(' · ');

	/*
	 * With the RGB group switched off, every LED that has settings of its own
	 * is driven, so the backend lists them instead of naming the one picked in
	 * the form. The bar then shows the brightest of them, and the caption gets
	 * one clause per LED - "off" alone would be wrong while its neighbours are
	 * lit. Backends that drive a single light do not send the list at all.
	 */
	if (Array.isArray(st.leds) && st.leds.length > 1) {
		var effectLabels = {};

		(desc.effects || []).forEach(function(effect) {
			effectLabels[effect.value] = effect.label;
		});

		ledHint = st.leds.map(function(led) {
			var parts = [ led.name || '?' ];

			if (led.mode === 'off') {
				parts.push(_('Off'));
			}
			else {
				if (led.mode === 'manual' && effectLabels[led.effect])
					parts.push(effectLabels[led.effect]);

				if (led.brightness_percent != null)
					parts.push(pct(led.brightness_percent) + '%');
			}

			return parts.join(' ');
		}).join(' · ');

		ledPercent = Math.max.apply(null, st.leds.map(function(led) {
			return Number(led.brightness_percent) || 0;
		}));
	}

	/*
	 * The fan block is assembled from whichever fields the document actually
	 * carries, because the two backends measure different things: the vendor
	 * daemon reads a tachometer and reports RPM, the generic one reports the
	 * duty cycle it wrote, because most hwmon fan devices have no tachometer at
	 * all. Rendering "0 RPM" for a backend that never claimed to know the speed
	 * would be worse than not showing a speed.
	 */
	var pwm255 = st.fan_pwm_0_255;
	var fanPercent = st.target_pwm != null
		? pct(st.target_pwm)
		: (pwm255 != null ? pct(pwm255 * 100 / 255) : 0);
	var fanValue, fan = [];

	if (st.measured_rpm != null || st.target_rpm != null)
		fanValue = (st.measured_rpm || 0) + ' RPM';
	else if (st.target_pwm != null)
		fanValue = pct(st.target_pwm) + '%';
	else if (pwm255 != null)
		fanValue = pwm255 + '/255';
	else
		fanValue = '--';

	if (st.fan_mode != null)
		fan.push(st.fan_mode);

	if (st.thermal_state != null)
		fan.push(_('thermal state') + ' ' + st.thermal_state);

	if (st.target_rpm != null || st.measured_rpm != null)
		fan.push(_('target') + ' ' + (st.target_rpm || 0) + ' RPM' +
			', ' + _('measured') + ' ' + (st.measured_rpm || 0) + ' RPM');

	if (pwm255 != null)
		fan.push('PWM ' + pwm255 + '/255');
	else if (st.target_pwm != null)
		fan.push('PWM ' + pct(st.target_pwm) + '%');

	/*
	 * Temperature: the hottest reading is promoted to a metric block of its
	 * own, beside lighting and fan, so the one number that matters at a glance
	 * carries the same weight as they do. It is picked by value rather than by
	 * position: only the sysfs descriptor publishes a separate `hottest_c`
	 * entry, while the vendor's list is just its zones. The remaining sensors
	 * stay one row each, the bar mapping a reading onto 0-100 °C in its tone's
	 * colour.
	 */
	var sensors = backend.sensors(desc, st);
	var hottest = null, rest;

	sensors.forEach(function(sensor) {
		var n = Number(sensor.value);

		if (isFinite(n) && (!hottest || n > Number(hottest.value)))
			hottest = sensor;
	});

	rest = sensors.filter(function(sensor) {
		return sensor !== hottest;
	});

	var blocks = [
		metric('led', _('Lighting'), pct(ledPercent),
			ledPercent == null ? '--' : pct(ledPercent) + '%',
			ledHint, 'ok'),
		metric('fan', _('Fan'), fanPercent, fanValue, fan.join(' · '), 'ok')
	];

	if (hottest)
		blocks.push(metric('temp', hottest.label, pct(hottest.value),
			sensorValue(hottest), null, toneOf(hottest.value)));

	if (rest.length || !sensors.length)
		blocks.push(tempList(rest));

	fill(e, [ E('div', { 'class': 'lfc-status' }, blocks) ]);
}

/*
 * Whether the descriptor offers a given half at all.
 *
 * A backend that drives the kernel's classes may find LEDs and no fan, or a fan
 * and no LEDs, and the descriptor says so by leaving the corresponding list
 * empty. Rendering the section anyway would put an empty dropdown on the page
 * and invite the user to save a setting that nothing will read.
 */
function hasLed(desc) {
	if (!desc.ledModes || !desc.ledModes.length)
		return false;

	if (desc.ledDeviceKey)
		return !!(desc.ledDevices && desc.ledDevices.length);

	return true;
}

function hasFan(desc) {
	return !!desc.fan;
}

/*
 * The page shown when there is no backend this view can drive.
 *
 * It is deliberately not an empty form: a form that saves settings nothing
 * reads is worse than no form, because it looks like it worked. Saying so
 * plainly is the honest outcome.
 *
 * Two different situations land here and they need different words, because
 * only one of them is the user's to fix. An empty list means no backend is
 * usable - either none is installed, or the kernel exposes nothing this page
 * can drive. A non-empty list means the device has a backend this page has no
 * descriptor for, which is a page older than the hardware, and the answer to
 * that is to update the app.
 */
/*
 * Give each section's last row the same gap at the bottom that the theme puts
 * between the rows.
 *
 * Argon - both the 2.x line and the 3.x rewrite - draws a CBI section as a card
 * whose heading carries its own inset (1rem by default), while .cbi-section-node
 * spaces the value rows with a flex gap and has no padding of its own. The
 * section therefore ends at the bottom edge of its last row, and the card looks
 * clipped; the heading's inset above has no counterpart below. Argon solves
 * this for its own pages by padding the node, so the same line does the same
 * thing here.
 *
 * var(--field-gap, 1rem) reads Argon 3's own spacing variable where it exists,
 * so the new space tracks that theme's rhythm, and falls back to 1rem for Argon
 * 2.x and the other card themes, which use that value literally. The selector
 * stops at this page's map, so no other page is affected, and it matches both
 * sections - the fan card has exactly the same bottom edge.
 */
function addSectionSpacing() {
	if (document.getElementById('ledfancontrol-spacing'))
		return;

	document.head.appendChild(E('style', { 'id': 'ledfancontrol-spacing' }, [
		/*
		 * The sections now sit in tab panes, so the selector follows them one
		 * level down; everything the paragraph above says still applies.
		 */
		'.cbi-map > .cbi-map-tabbed > .cbi-section > .cbi-section-node {',
		'  padding-bottom: var(--field-gap, 1rem);',
		'}',

		/*
		 * Status bars. The colours are literal rather than theme variables
		 * because the two themes name their palette differently; these work on
		 * both a light and a dark background, and the track is a translucent
		 * grey that takes the page's own background through it.
		 */
		'.lfc-status {',
		'  display: flex;',
		'  flex-direction: column;',
		'  gap: 1.15rem;',
		'  padding: 0 var(--section-inset, 0);',
		'}',
		'.lfc-head {',
		'  display: flex;',
		'  align-items: baseline;',
		'  justify-content: space-between;',
		'  gap: 0.75rem;',
		'}',
		'.lfc-label { font-weight: 600; }',
		'.lfc-value {',
		'  font-variant-numeric: tabular-nums;',
		'  white-space: nowrap;',
		'}',
		'.lfc-track {',
		'  margin-top: 0.4rem;',
		'  height: 10px;',
		'  border-radius: 999px;',
		'  background: rgba(128, 128, 128, 0.22);',
		'  overflow: hidden;',
		'}',
		'.lfc-fill {',
		'  height: 100%;',
		'  border-radius: 999px;',
		'  background: linear-gradient(90deg, #64b5f6, #1565c0);',
		'  transition: width 0.4s ease;',
		'}',
		'.lfc-metric[data-metric="fan"] .lfc-fill,',
		'.lfc-metric[data-metric="temp"] .lfc-fill {',
		'  background: linear-gradient(90deg, #aed581, #2e7d32);',
		'}',
		'.lfc-metric[data-tone="warm"] .lfc-fill {',
		'  background: linear-gradient(90deg, #ffe082, #f9a825);',
		'}',
		'.lfc-metric[data-tone="hot"] .lfc-fill {',
		'  background: linear-gradient(90deg, #ef9a9a, #c62828);',
		'}',
		'.lfc-temps {',
		'  display: flex;',
		'  flex-direction: column;',
		'  gap: 0.6rem;',
		'}',
		'.lfc-group-title { font-weight: 600; }',
		'.lfc-rows {',
		'  display: flex;',
		'  flex-direction: column;',
		'  gap: 0.55rem;',
		'}',
		'.lfc-row {',
		'  display: grid;',
		'  grid-template-columns: 9em minmax(0, 1fr) auto;',
		'  align-items: center;',
		'  gap: 0.75rem;',
		'}',
		'.lfc-row-label {',
		'  font-size: 0.92em;',
		'  overflow-wrap: anywhere;',
		'}',
		'.lfc-row-value {',
		'  font-size: 0.92em;',
		'  font-variant-numeric: tabular-nums;',
		'  white-space: nowrap;',
		'}',
		'.lfc-row .lfc-track {',
		'  margin-top: 0;',
		'  height: 8px;',
		'}',
		'.lfc-row .lfc-fill {',
		'  background: linear-gradient(90deg, #aed581, #2e7d32);',
		'}',
		'.lfc-row[data-tone="warm"] .lfc-fill {',
		'  background: linear-gradient(90deg, #ffe082, #f9a825);',
		'}',
		'.lfc-row[data-tone="hot"] .lfc-fill {',
		'  background: linear-gradient(90deg, #ef9a9a, #c62828);',
		'}',
		'.lfc-hint {',
		'  margin-top: 0.35rem;',
		'  font-size: 0.85em;',
		'  opacity: 0.72;',
		'  word-break: break-word;',
		'}'
	].join('\n')));
}

/*
 * Assemble the rendered map into tabs: one tab per configuration section, plus
 * the live status tab.
 *
 * form.Map can tab itself, but a tabbed map is built from its sections alone,
 * and the status is not a section - it renders data the daemon publishes rather
 * than a configuration value. So the group is assembled here instead, carrying
 * exactly the markup form.js produces when a map is tabbed: a div.cbi-map-tabbed
 * holding panes that have data-tab and data-tab-title, with ui.tabs.initTabGroup()
 * called afterwards to insert the menu above them.
 *
 * A section node becomes a pane as it stands. That is what a tabbed CBI map
 * does too, and it matters in card themes: Argon draws a [data-tab-title] pane
 * as a card, so wrapping a rendered section in another pane would nest one card
 * inside another.
 *
 * It runs again after every map re-render - saving the form re-draws the map
 * before the page reloads - and returns early when the group is already there.
 */
function decorateMap(mapEl, statusPane) {
	var i, group, sections = [];

	if (!mapEl)
		return mapEl;

	for (i = 0; i < mapEl.children.length; i++)
		if (mapEl.children[i].classList.contains('cbi-map-tabbed'))
			return mapEl;

	for (i = 0; i < mapEl.children.length; i++)
		if (mapEl.children[i].classList.contains('cbi-section'))
			sections.push(mapEl.children[i]);

	group = E('div', { 'class': 'cbi-map-tabbed' });

	sections.forEach(function(sec, index) {
		var inner = sec.querySelector('.cbi-section-node');
		var heading = sec.querySelector('h3');
		var name = inner ? inner.getAttribute('data-section-id') : null;

		if (!name)
			name = 'section' + index;

		sec.setAttribute('data-tab', name);
		sec.setAttribute('data-tab-title', heading ? heading.textContent : name);
		group.appendChild(sec);
	});

	group.appendChild(statusPane);
	mapEl.appendChild(group);
	ui.tabs.initTabGroup(group.childNodes);

	return mapEl;
}

function renderUnsupported(available) {
	var found = (available && available.length) ? available.join('", "') : null;

	return E('div', { 'class': 'cbi-map' }, [
		E('h2', {}, _('LED & Fan Control')),
		E('div', { 'class': 'cbi-section' }, [
			E('p', {}, found
				? _('This device has a "%s" backend, but this version of the page has no support for it.').format(found)
				: _('No supported LED and fan backend was found on this device.')),
			E('p', {}, found
				? _('The backend is installed and running; it is only this configuration page that is out of date.')
				: _('This page drives the lighting and the fan either through a vendor daemon or through the kernel\'s own LED, hwmon and thermal interfaces. Neither was found here.'))
		])
	]);
}

/* ------------------------------------------------------------------------ */
/* Per-LED settings                                                          */
/* ------------------------------------------------------------------------ */

/*
 * The LED whose settings the fields currently show, and the options bound to
 * it.
 *
 * Module state rather than a property of the view because the option hooks
 * below are closures created while the form is built, and they have to agree
 * with the dropdown about which LED is being edited. load() resets it, so a
 * reload starts from what is actually in the configuration.
 *
 * `spare` is the individual LED the page returns to when the RGB group is
 * switched off again; it is not stored anywhere, because the configuration
 * itself only remembers the device currently in force.
 */
/* The virtual option name behind the RGB group checkbox; never stored. */
var RGB_GROUP_KEY = 'rgbgroup';

var ledState = {
	device: '',
	spare: '',
	deviceOpt: null,
	map: null,
	options: []
};

/*
 * Transliterate a kernel LED name into something libuci accepts as an option
 * name.
 *
 * libuci's name grammar is [A-Za-z0-9_] and nothing else. It answers
 * `blue:status_mode` with "Parse error (invalid character in name field)", and
 * hyphens and dots are refused the same way - only *values* may contain them.
 * Every LED name the kernel publishes on the reference board has a colon or a
 * hyphen in it (blue:status, green:lan-3, mt76-phy0), so the name has to be
 * rewritten before it can be part of an option name.
 *
 * The daemon applies exactly the same rule with tr(1) when it reads these
 * settings back, and the two must not drift: a name spelled differently here
 * would leave the daemon reading an option the page never wrote, which looks
 * exactly like the setting being ignored.
 */
function san(name) {
	return String(name === null || name === undefined ? '' : name)
		.replace(/[^A-Za-z0-9_]/g, '_');
}

/*
 * The UCI option one LED setting is stored under, for the LED currently chosen
 * in the dropdown.
 *
 * With no LED chosen the plain name is used. That is what the configuration
 * meant before the settings became per-LED, and it is what the daemon falls
 * back to, so a board whose LED has not been picked yet behaves as it always
 * did.
 */
function ledKey(desc, base) {
	if (!desc.ledKeyTemplate || !ledState.device)
		return base;

	return desc.ledKeyTemplate.format(san(ledState.device), base);
}

/*
 * Read one LED setting for the LED currently chosen, walking the same chain the
 * daemon walks: this LED's own value, then the plain one the setting used to
 * live under, then nothing - in which case the option's default fills the
 * widget.
 *
 * The middle step is what keeps the page honest. Without it an LED that has no
 * settings of its own yet would display the built-in default while the daemon
 * applied the older global setting, so the page would be showing a value that
 * is not in force.
 */
function ledRead(desc, sid, base) {
	var v = uci.get(desc.config, sid, ledKey(desc, base));

	if (v === null || v === undefined || v === '')
		v = uci.get(desc.config, sid, base);

	return (v === null || v === undefined || v === '') ? null : v;
}

/*
 * Put one LED setting into its widget.
 *
 * CBI offers no way to re-read a single option from the configuration:
 * render() draws the value cached at load time, and Map.reset() only re-renders
 * - it does not re-read either. So the dropdown has to set the widgets itself.
 * getUIElement() is the supported way in, and it is the same widget formvalue()
 * reads, so a save afterwards sees the new value.
 */
function ledShow(desc, sid, entry) {
	var elem = entry.opt.getUIElement(sid);
	var v;

	if (!elem)
		return;

	v = ledRead(desc, sid, entry.base);

	/*
	 * An LED with neither a value of its own nor a global one to inherit gets
	 * the option's default - and that has to be applied here rather than left
	 * to CBI. CBI fills a widget from the default only while rendering, and
	 * this widget was rendered for a different LED; leaving it alone would put
	 * the previous LED's value on screen under the new LED's name.
	 */
	if (v === null)
		v = entry.fallback;

	if (v !== null && v !== undefined)
		elem.setValue(v);

	/*
	 * A stored value the option does not offer - a colour this board can no
	 * longer mix, or a leftover from another backend - leaves the list empty,
	 * because assigning a value with no matching entry clears it. An empty
	 * value is not a setting this page accepts and would make the next save
	 * fail with "must not be empty", so the default stands in instead.
	 */
	if (!elem.getValue() && entry.fallback !== null && entry.fallback !== undefined)
		elem.setValue(entry.fallback);

	entry.shown = elem.getValue();

	/*
	 * Keep CBI's cached value in step with the widget.
	 *
	 * parse() writes an option only when the widget differs from the value CBI
	 * cached for it, and that cache was filled by load() - which ran for the LED
	 * the configuration named when the page loaded, not the one now selected.
	 * Left alone it is the wrong LED's value, and both answers it can give are
	 * wrong: an edit that happens to equal the old LED's value looks unchanged
	 * and is never stored, so the field snaps back to the inherited setting on
	 * the next reload; and an untouched field that merely differs from it looks
	 * edited and is stored, which quietly stops this LED inheriting the global
	 * settings at all.
	 *
	 * Setting it here makes the cache mean what parse() assumes it means - the
	 * value stored for what is on screen - so an untouched field compares equal
	 * and is left alone, and a real edit compares unequal and is written.
	 */
	entry.opt.cfgvalue(sid, entry.shown);
}

/*
 * Put the current LED's settings on screen and let CBI redraw the rows that
 * depend on them.
 *
 * The second half is not optional. CBI decides which depends() rows are
 * visible in checkDepends(), which it runs from a `widget-change` event that
 * the widgets raise from their own change listeners - and ledShow() calls
 * setValue(), which raises nothing. The map does run checkDepends once on the
 * dropdown's change, but that happens before the onchange handler below has
 * moved the mode and effect fields to the new LED's values, so it judges them
 * by the old LED's settings. The visible result was a control mode reading
 * "manual" while the manual-effect row stayed hidden, until the mode was
 * changed by hand and the event fired for real.
 *
 * Calling the map's checkDepends() runs that same pass on the values now in
 * the widgets: it compares each option's current visibility with what its
 * depends() asks for and toggles the rows that disagree.
 *
 * It has to be the map's, not the section's. One section pass walks the options
 * in order and judges each by the visibility of the options it depends on, so a
 * row that is itself being switched on in the same pass still counts as hidden
 * to the rows below it - the manual-colour row depends on both the mode and the
 * effect row, and the effect row precedes it, so a single pass left the colour
 * hidden under a visible effect. The map's version repeats the pass until no
 * row changes, and updates any tab visibility with the result.
 */
function ledRefresh(desc, sid) {
	ledState.options.forEach(function(entry) {
		ledShow(desc, sid, entry);
	});

	if (ledState.options.length)
		ledState.map.checkDepends();
}

/*
 * Move the four settings fields from one LED to another.
 *
 * Anything edited but not yet saved is first written into the changeset under
 * the LED it was edited on. Choosing a different LED is not a save, so without
 * this the edit would simply vanish - which is the same class of bug as the one
 * where saving one LED clobbered another's settings.
 *
 * It goes into the changeset rather than to the configuration file, so it is
 * committed or discarded along with the rest of the page. And because uci.get()
 * merges the changeset over the stored values, choosing that LED again brings
 * the unsaved edit back with it.
 */
function ledSwitch(desc, sid, device) {
	var prev = ledState.device;

	if (prev && prev !== device) {
		ledState.options.forEach(function(entry) {
			var elem = entry.opt.getUIElement(sid);
			var v = elem ? elem.getValue() : null;

			if (v === null || v === '' || v === entry.shown)
				return;

			uci.set(desc.config, sid,
				desc.ledKeyTemplate.format(san(prev), entry.base), v);
		});
	}

	ledState.device = device || '';

	ledRefresh(desc, sid);
}

/*
 * Bind one of the four LED settings to the LED chosen in the dropdown instead
 * of to a fixed option name.
 *
 * CBI resolves an option's name at load, write and remove time and nowhere
 * else, so replacing those three methods is all it takes to move an option
 * between keys. Its widget, its DOM id and its depends() wiring stay where they
 * are, which is what keeps this a single short section rather than a block of
 * fields for every LED on the board.
 *
 * There is no per-option `save` hook in CBI - `save` exists only on the map -
 * which is what an earlier attempt at this got wrong, and why the fields used
 * to come back as the default after a save.
 *
 * A descriptor that stores its settings once for the whole board - the vendor
 * daemon, which owns its channels outright and has no LED list - names no
 * template, and is left exactly as it was.
 */
function ledBind(desc, o, base) {
	if (!desc.ledKeyTemplate)
		return;

	/*
	 * CBI treats "the widget holds the option's default" as "nothing was
	 * chosen": parse() sends an option whose value equals its default straight
	 * to remove(), for any option that is rmempty - and rmempty is true by
	 * default, which the colour and effect options are. Removing the value is
	 * the right answer for a setting that has one home, but not here: it would
	 * make choosing the default for an LED delete that LED's setting, so the
	 * LED would fall back to the global one and quietly apply a different
	 * value than the one on screen.
	 *
	 * With rmempty off, a value the user chose is stored even when it happens
	 * to equal the default, and the LED stops inheriting. The value can never
	 * be empty for these options - ledShow() puts the default in rather than
	 * leaving the list blank - so the "must not be empty" rejection that
	 * rmempty also guards against cannot fire.
	 */
	o.rmempty = false;

	o.load = function(sid) {
		return ledRead(desc, sid, base);
	};

	o.write = function(sid, val) {
		return this.map.data.set(desc.config, sid, ledKey(desc, base), val);
	};

	o.remove = function(sid) {
		this.map.data.unset(desc.config, sid, ledKey(desc, base));
	};

	ledState.options.push({
		base: base,
		opt: o,
		fallback: o.default,
		shown: null
	});
}

return view.extend({
	load: function() {
		var self = this;

		ledState.device = '';
		ledState.spare = '';
		ledState.deviceOpt = null;
		ledState.map = null;
		ledState.options = [];

		return backend.detect().then(function(det) {
			self.det = det;

			if (!det.descriptor.config)
				return;

			return uci.load(det.descriptor.config).then(function() {
				/*
				 * Which LED the settings belong to has to be known before the
				 * form loads, because that is what the options read their value
				 * from - see ledBind().
				 */
				if (det.descriptor.ledDeviceKey) {
					var group = false;
					var firstSingle = '';

					ledState.device = uci.get(det.descriptor.config, 'led',
						det.descriptor.ledDeviceKey) || '';

					(det.descriptor.ledDevices || []).forEach(function(l) {
						if (l.rgb && l.name === ledState.device)
							group = true;

						if (!l.rgb && !firstSingle)
							firstSingle = l.name;
					});

					/*
					 * When the configuration names the RGB group, the checkbox
					 * starts ticked and `spare` is the LED it goes back to when
					 * the box is cleared - the first real LED the device lists,
					 * which is the one the old single-device page would have
					 * offered first.
					 */
					ledState.spare = group ? firstSingle : ledState.device;
				}
			});
		});
	},

	render: function() {
		var det = this.det || { descriptor: backend.NONE, available: [] };
		var desc = det.descriptor;
		var m, s, o, v;

		if (!desc.config)
			return renderUnsupported(det.available);

		addSectionSpacing();

		m = new form.Map(desc.config, _('LED & Fan Control'),
			_('Unified control of the RGB PWM lighting and of the fan thermal control. A change takes effect as soon as it is saved and applied.'));

		/* Kept for ledRefresh(), which asks the map to re-run the dependency
		 * pass after it has moved the LED fields to another LED. */
		ledState.map = m;

		/*
		 * The live status is its own tab, and the configuration sections each
		 * get one. This pane is built here; the sections only exist after
		 * m.render(), so the group is put together in decorateMap(). It carries
		 * the same classes and attributes a CBI section node gets in a tabbed
		 * map, because that is what both ui.tabs and the themes recognise.
		 */
		var statusPane = E('div', {
			'class': 'cbi-section',
			'data-tab': 'status',
			'data-tab-title': _('Live status')
		}, [
			E('h3', {}, _('Live status')),
			E('div', { 'class': 'cbi-section-node', 'id': 'ledfancontrol_status' },
				E('em', {}, _('Reading…')))
		]);

		/*
		 * Saving re-draws the map through renderContents(), which rebuilds the
		 * map element from the sections alone and would drop the tab wrappers.
		 * Decorate again, so the page never flashes back to the stacked layout
		 * between the save and the reload that follows it.
		 */
		var renderContents = m.renderContents;

		m.renderContents = function() {
			return renderContents.apply(this, arguments).then(function(mapEl) {
				return decorateMap(mapEl, statusPane);
			});
		};

		/* ---------------------------------------------------------------- */
		/* RGB LED                                                           */
		/* ---------------------------------------------------------------- */
		if (hasLed(desc)) {
			s = m.section(form.NamedSection, 'led', desc.sections.led, _('System RGB LED'));
			s.addremove = false;

			/*
			 * Which LED to drive is only a question on a board where the page
			 * has a choice; the vendor daemon owns its channels outright and
			 * leaves the list empty, so these options do not appear for it.
			 */
			var ledGroups = [], ledSingles = [], group = null, groupOpt = null;

			if (desc.ledDeviceKey && desc.ledDevices.length) {
				desc.ledDevices.forEach(function(l) {
					if (l.rgb)
						ledGroups.push(l);
					else
						ledSingles.push(l);
				});

				group = ledGroups[0] || null;

				/*
				 * The synthetic RGB group is not a LED the kernel publishes,
				 * and it is not a fourth entry to choose between: it is a
				 * switch that says "drive the three channels as one lamp". So
				 * it is offered as a checkbox, and the dropdown below then
				 * holds only real LEDs. Clearing the box returns to the LED
				 * the page was showing before, and every channel that was
				 * given settings of its own now applies on its own.
				 *
				 * It appears only when there is something to return to; a
				 * board with a group and no individual LEDs would lose its
				 * only choice when the box was cleared.
				 */
				if (group && ledSingles.length) {
					/*
					 * The descriptor's own label spells out the kernel suffix
					 * ("RGB group — system"), which means nothing to someone
					 * reading the page; the checkbox speaks of what it does.
					 */
					groupOpt = s.option(form.Flag, RGB_GROUP_KEY,
						_('RGB light group'));
					groupOpt.default = '0';
					groupOpt.rmempty = false;

					/*
					 * The checkbox has no option of its own in the
					 * configuration: it is a view onto led.device, checked
					 * exactly while that names the group. load() derives the
					 * state, and the handlers below write led.device directly,
					 * so write() and remove() must not touch the configuration
					 * - the virtual option name would otherwise be stored.
					 */
					groupOpt.load = function() {
						return ledState.device === group.name ? '1' : '0';
					};
					groupOpt.write = function() {};
					groupOpt.remove = function() {};

					groupOpt.onchange = function(ev, sid, value) {
						var device = (value === '1') ? group.name : ledState.spare;
						var elem;

						if (!device)
							return;

						uci.set(desc.config, sid, desc.ledDeviceKey, device);

						/*
						 * The dropdown was rendered before the box was
						 * cleared, and CBI refuses to save it empty. Put the
						 * LED it is returning to into it first, so the
						 * dependency pass ledSwitch() runs sees the value the
						 * page is about to show.
						 */
						if (value === '0' && ledState.deviceOpt) {
							elem = ledState.deviceOpt.getUIElement(sid);
							if (elem) {
								elem.setValue(device);
								ledState.deviceOpt.cfgvalue(sid, device);
							}
						}

						ledSwitch(desc, sid, device);
					};
				}

				o = s.option(form.ListValue, desc.ledDeviceKey, _('LED'));

				desc.ledDevices.forEach(function(l) {
					if (l === group)
						return;

					o.value(l.name, l.label
						? l.label
						: (l.multicolor
							? l.name + ' — ' + _('multicolour')
							: l.name));
				});

				o.default = '';
				o.rmempty = false;

				/*
				 * The fields below edit one LED at a time, but saving no longer
				 * means "drive only this one": the daemon applies every LED that
				 * has settings of its own, which is what makes combinations such
				 * as blue steady with green blinking possible.
				 */
				o.description = _('Every LED with saved settings is driven; this list picks the one the fields below edit.');

				if (groupOpt) {
					/*
					 * Choosing the group replaces the dropdown, so it is
					 * hidden while the box is ticked. led.device is written by
					 * the handlers above instead, and remove() must not run
					 * when the hidden row is skipped at save time - it would
					 * delete the group name that is the current selection.
					 */
					o.depends(RGB_GROUP_KEY, '0');
					o.write = function() {};
					o.remove = function() {};
				}

				/*
				 * Choosing an LED chooses whose settings the three fields below
				 * show, so the choice has to be acted on rather than just
				 * stored. CBI hands onchange the section id and the new value;
				 * see ledSwitch() for what it does with them.
				 */
				if (desc.ledKeyTemplate) {
					o.onchange = function(ev, sid, value) {
						if (groupOpt) {
							uci.set(desc.config, sid, desc.ledDeviceKey, value);
							ledState.spare = value;
						}

						ledSwitch(desc, sid, value);
					};

					/* Kept so that render() can ask the rendered dropdown which
					 * LED it ended up showing; see the note there. */
					ledState.deviceOpt = o;
				}
			}

			o = s.option(form.ListValue, desc.ledModeKey, _('Control mode'));
			desc.ledModes.forEach(function(mode) {
				o.value(mode.value, mode.label);
			});
			o.default = desc.ledModes[0].value;
			o.rmempty = false;
			ledBind(desc, o, desc.ledModeKey);

			/*
			 * A colour only means something for the effects that actually use
			 * one. depends() entries are OR-ed by CBI - each entry is an AND of
			 * its own keys, and the entries are alternatives - so one entry per
			 * colour-taking effect shows the list for exactly those effects.
			 *
			 * Which effects those are, and whether the board can mix a colour
			 * at all, are properties of the backend: the descriptor's colour
			 * list is empty where no LED can, and the option is then left out
			 * entirely rather than offered and ignored.
			 */
			if (desc.colours.length) {
				o = s.option(form.ListValue, desc.ledColorKey, _('Manual colour'));
				desc.colours.forEach(function(c) {
					o.value(c.value, c.label);
				});
				o.default = desc.colours[0].value;

				/*
				 * The colour row follows the device as well as the mode and the
				 * effect. On a board whose list contains both an RGB group and
				 * a plain indicator, offering a colour for the indicator would
				 * be a control that does nothing: a monochrome channel has no
				 * colour to mix. Devices that can mix one are the multicolour
				 * LEDs and the rgbGroups() the sysfs descriptor builds. A
				 * backend without a device list has no such split and keeps the
				 * old two-key dependency.
				 */
				var colourDevices = (desc.ledDeviceKey ? desc.ledDevices : [])
					.filter(function(l) {
						return l.multicolor && l !== (groupOpt ? group : null);
					});

				desc.effects.forEach(function(e) {
					if (!e.colour)
						return;

					/*
					 * With the group box present, the group itself is not in
					 * the dropdown, so its colour row has to follow the
					 * checkbox instead; the remaining devices still follow
					 * their own entry. A board without a device list keeps the
					 * old two-key dependency, and one whose only colour device
					 * is the group must not fall back to it.
					 */
					var targets = colourDevices.length ? colourDevices
						: (groupOpt ? [] : [ null ]);

					targets.forEach(function(l) {
						/*
						 * Built rather than written as a literal, because both
						 * keys belong to the backend rather than to this file.
						 */
						var dep = {};

						dep[desc.ledModeKey] = 'manual';
						dep[desc.ledEffectKey] = e.value;
						if (l)
							dep[desc.ledDeviceKey] = l.name;

						o.depends(dep);
					});

					if (groupOpt) {
						var gdep = {};

						gdep[desc.ledModeKey] = 'manual';
						gdep[desc.ledEffectKey] = e.value;
						gdep[RGB_GROUP_KEY] = '1';

						o.depends(gdep);
					}
				});

				/*
				 * Retain the stored colour while the option is hidden.
				 *
				 * CBI deletes the value of every option whose depends() is
				 * unsatisfied unless `retain` is set - form.js sends an
				 * inactive option straight to remove(). That is the wrong
				 * answer for a colour twice over: the user's choice would be
				 * silently dropped the moment they picked an effect that takes
				 * no colour, and the save after that would ask rpcd to delete
				 * an option that is no longer in the configuration, which it
				 * answers with UBUS_STATUS_NOT_FOUND - the "未找到资源" this
				 * page used to report.
				 */
				o.retain = true;
				ledBind(desc, o, desc.ledColorKey);
			}

			o = s.option(form.ListValue, desc.ledEffectKey, _('Manual effect'));
			desc.effects.forEach(function(e) {
				o.value(e.value, e.label);
			});
			o.default = desc.effects.length ? desc.effects[0].value : null;
			o.depends(desc.ledModeKey, 'manual');

			/* Retained while the LED is not in manual mode - see above. */
			o.retain = true;
			ledBind(desc, o, desc.ledEffectKey);

			o = s.option(form.ListValue, desc.brightnessKey, _('Brightness'));
			for (v = desc.brightness.min; v <= desc.brightness.max; v += desc.brightness.step)
				o.value(String(v), v + '%');
			o.default = String(desc.brightness.default);
			o.rmempty = false;
			ledBind(desc, o, desc.brightnessKey);
		}

		/* ---------------------------------------------------------------- */
		/* Cooling fan                                                       */
		/* ---------------------------------------------------------------- */
		if (hasFan(desc)) {
			s = m.section(form.NamedSection, 'fan', desc.sections.fan, _('Cooling fan'));
			s.addremove = false;

			/*
			 * Which hwmon device is the fan, on a board that has more than one
			 * candidate. The daemon matches on the name the driver reports, so
			 * what is stored here is that name - never the hwmon index, which
			 * moves between boots.
			 */
			if (desc.hwmonKey && desc.fanDevices.length) {
				o = s.option(form.ListValue, desc.hwmonKey, _('Fan device'));

				desc.fanDevices.forEach(function(h) {
					o.value(h.name, h.tach
						? h.name + ' — ' + _('with tachometer')
						: h.name);
				});

				o.default = desc.fanDevices[0].name;
				o.rmempty = false;
			}

			/*
			 * The trip point in this description is the backend's, so it is
			 * read from the descriptor rather than written into the string, and
			 * the sentence is only used by a backend that has one.
			 */
			o = s.option(form.ListValue, desc.fanModeKey, _('Control mode'),
				desc.fan.overtempC != null
					? _('Manual mode still keeps the forced full speed protection above %d °C.')
						.format(desc.fan.overtempC)
					: null);
			desc.fanModes.forEach(function(mode) {
				o.value(mode.value, mode.label);
			});
			o.default = desc.fanModes[0].value;
			o.rmempty = false;

			/*
			 * The two speed options are built from `steps` when the backend's
			 * table is an irregular list - the vendor daemon's RPM values are -
			 * and from min/max/step when it is a plain range, which is what a
			 * duty cycle is. Either way the unit comes from the descriptor.
			 */
			var speeds = function(which) {
				if (desc.fan.steps && desc.fan.steps[which])
					return desc.fan.steps[which].map(String);

				var out = [];
				for (var n = desc.fan.min; n <= desc.fan.max; n += desc.fan.step)
					out.push(String(n));

				return out;
			};

			var mins = speeds('min');

			/*
			 * The "(recommended)" marker follows the value the descriptor names
			 * rather than the head of the list. The vendor daemon's list now
			 * opens at 1000 RPM, which the daemon itself raises to 1500, so
			 * marking the first entry would recommend a speed that cannot be
			 * set. A backend that names no recommended value keeps the older
			 * behaviour and marks its first entry.
			 */
			var recommended = desc.fan.recommendedMin != null
				? String(desc.fan.recommendedMin)
				: mins[0];

			o = s.option(form.ListValue, desc.fan.minKey,
				_('Minimum speed in automatic mode'));
			mins.forEach(function(val) {
				o.value(val, val + ' ' + desc.fan.unit +
					(val === recommended ? ' (' + _('recommended') + ')' : ''));
			});
			o.default = String(desc.fan.defaultMin != null
				? desc.fan.defaultMin
				: desc.fan.steps.min[0]);
			o.depends(desc.fanModeKey, 'auto');

			/* Retained while the fan is not in automatic mode - see above. */
			o.retain = true;

			o = s.option(form.ListValue, desc.fan.manualKey, _('Manual target speed'));
			speeds('manual').forEach(function(val) {
				o.value(val, val + ' ' + desc.fan.unit);
			});
			o.default = String(desc.fan.defaultManual != null
				? desc.fan.defaultManual
				: desc.fan.steps.manual[2]);
			o.depends(desc.fanModeKey, 'manual');

			/* Retained while the fan is not in manual mode - see above. */
			o.retain = true;

			/*
			 * The remaining numeric knobs, whatever they are. The descriptor
			 * supplies the label, the explanation and the range; the view only
			 * knows they are whole numbers. That keeps a backend which grows a
			 * setting - a second curve point, a spin-up delay - from needing a
			 * line here.
			 */
			(desc.extraFields || []).forEach(function(f) {
				o = s.option(form.Value, f.key,
					f.unit ? f.label + ' (' + f.unit + ')' : f.label,
					f.description);

				o.datatype = 'range(%d,%d)'.format(f.min, f.max);
				o.default = String(f.default);
				o.rmempty = false;
				o.depends(desc.fanModeKey, 'auto');

				/* Retained while the fan is not in automatic mode - see above. */
				o.retain = true;
			});
		}

		return m.render().then(function(node) {
			/*
			 * A <select> with no entry marked selected shows its first one, so
			 * the LED on screen is not always the LED the configuration names:
			 * a configuration whose `device` is still empty - a fresh install -
			 * draws the first LED of the list. Take the device from the dropdown
			 * rather than from the configuration, so that the settings shown are
			 * always the ones belonging to the LED shown.
			 *
			 * The exception is the RGB group: the dropdown does not list it, so
			 * while the group box is ticked the dropdown falls back to its first
			 * LED and its value means nothing.
			 */
			var devElem = ledState.deviceOpt && ledState.deviceOpt.getUIElement('led');
			var inGroup = groupOpt && ledState.device === group.name;

			if (!inGroup && devElem && devElem.getValue())
				ledState.device = devElem.getValue();

			/*
			 * Then settle each field on what it should display: the stored value
			 * for this LED, or the option default where there is none. Drawing
			 * already did this from the values load() read, but load() ran
			 * against the device named in the configuration, which is the value
			 * just replaced - and drawing leaves a field blank when the stored
			 * value is not one the option offers. Both are corrected here, and
			 * the dependency rows follow - see ledRefresh().
			 *
			 * It also records what each field settled on; ledSwitch() compares
			 * against that to tell an edit from an untouched field.
			 */
			ledRefresh(desc, 'led');

			L.Poll.add(function() {
				return backend.status().then(function(st) {
					renderStatus(desc, st);
				});
			}, STATUS_INTERVAL);

			return node;
		});
	},

	/*
	 * Save the form, then hand the commit to ui.changes.apply() - the stock
	 * path, and the same one line the base view in luci.js runs.
	 *
	 * This override is deliberately the base implementation written out. It is
	 * spelled out rather than inherited only so that the reasoning below sits
	 * next to the code it protects: the page was changed into a hand-rolled
	 * ubus call once already, and the argument against doing that again is
	 * worth more here than in a commit message.
	 *
	 * Committing through uci.apply() over ubus instead - the obvious-looking
	 * thing, and what this page used to do - fails here for two independent
	 * reasons, and both of them are properties of the RPC rather than of
	 * anything this page gets wrong.
	 *
	 * It commits the whole session changeset, not this page's share of it.
	 * rpcd stages every config any open page has touched in one per-session
	 * delta directory, and uci apply walks that directory and refuses the
	 * call unless the session holds *write* ACL on every config in it
	 * (rpc_uci_apply_access() in rpcd's uci.c). A config the session may read
	 * but not write - wireless, left behind by another page in the same
	 * browser session - is enough to turn the call into
	 * UBUS_STATUS_PERMISSION_DENIED, which is the "没有权限" the button used
	 * to report. ui.changes.apply() posts to the admin/uci endpoint instead,
	 * which the LuCI dispatcher handles as root and where no per-config ubus
	 * ACL applies.
	 *
	 * It is also the rollback flavour of the call. LuCI's uci.apply() sends
	 * uci apply { rollback: true }, so rpcd snapshots the configuration and
	 * arms a timer, and it refuses a second rollback apply while one is
	 * pending (rpc_uci_apply()). Confirming is the caller's job, and the
	 * confirm loop LuCI wraps around it never ran here because this page
	 * reloaded itself as soon as the apply returned - so a second press
	 * inside the rollback window was denied, and an unconfirmed first press
	 * quietly reverted the configuration.
	 *
	 * ui.changes.apply() also reports "There are no changes to apply" rather
	 * than failing when the changeset is empty, which is what pressing the
	 * button without having edited anything produces, and it drives the
	 * confirm step and the reload itself.
	 *
	 * Nothing reloads the backend here on purpose. Committing the
	 * configuration runs reload_config, which fires the procd reload trigger
	 * both init scripts declare - service_triggers() in
	 * root/etc/init.d/ledfancontrol and in the vendor's factory-pwm - so the
	 * daemon is restarted by the commit itself. A separate rc.init call would
	 * only race the page reload the apply flow has already started.
	 */
	handleSaveApply: function(ev, mode) {
		return this.handleSave(ev).then(function() {
			ui.changes.apply(mode == '0');
		});
	}
});
