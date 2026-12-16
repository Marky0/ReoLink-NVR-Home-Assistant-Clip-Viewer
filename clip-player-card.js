/**
 * clip-player-card.js
 * A Home Assistant dashboard card that plays a Reolink NVR recording from a link,
 * starting a few seconds before an event (for example an intrusion alert).
 *
 *
 * Link format:
 *   /<dashboard-url>/<view-path>?cam=<camera name>&t=<event time>[&lead=<seconds>]
 *     cam   camera name exactly as shown in Media > Reolink (for example Front)
 *     t     event time as Unix seconds
 *     lead  optional, seconds of lead-in before the event (overrides the card's lead)
 *
 * Card configuration (all options are optional):
 *   type: custom:clip-player-card
 *   entity: camera.some_reolink_camera   Any Reolink camera entity. It is only used so that
 *                                        Home Assistant loads its video player.
 *   lead: 10          Seconds of lead-in before the event.
 *   resolution: High  Media > Reolink resolution folder to use: High or Low.
 *                     Low is H.264 and plays in every browser; High is H.265.
 *   camera: Front     Camera to use when the link has no cam=.
 *   muted: true       Start muted, so that browsers allow autoplay.
 *   debug: true       Show a status line under the video. Set to false to hide it.
 *
 * How it works (the same calls the Media browser makes):
 *   1. media_source/browse_media walks Reolink -> camera -> resolution -> day -> files.
 *   2. Each file label ("HH:MM:SS H:MM:SS") gives the file's start time and length.
 *   3. The file covering (event time - lead) is chosen:
 *        offset = (event time - lead) - file start      (all in seconds)
 *   4. media_source/resolve_media returns an HLS playlist, which is played in Home
 *      Assistant's own video player and then moved to the offset.
 *   Times are worked out in Home Assistant's time zone, not the browser's.
 *
 * Tested with Home Assistant 2026.12 and a Reolink RLN8-410 NVR. Not tested with
 * battery cameras or the Reolink Home Hub.
 */

const LABEL_RE = /(\d{1,2}):(\d{2}):(\d{2})\s+(\d{1,2}):(\d{2}):(\d{2})/;

const pad = (n) => String(n).padStart(2, '0');
const hms = (s) => `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(Math.floor(s % 60))}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ClipPlayerCard extends HTMLElement {
  setConfig(config) {
    this._config = { lead: 10, resolution: 'High', muted: true, debug: true, ...config };
  }

  getCardSize() { return 8; }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
    this._maybeRun();
  }

  connectedCallback() {
    this._onLocation = () => this._maybeRun();
    window.addEventListener('location-changed', this._onLocation);
    window.addEventListener('popstate', this._onLocation);
    this._maybeRun();
  }

  disconnectedCallback() {
    window.removeEventListener('location-changed', this._onLocation);
    window.removeEventListener('popstate', this._onLocation);
  }

  _build() {
    this.innerHTML = `<ha-card><div style="padding:16px">
      <div class="cpc-info" style="white-space:pre-line;font-size:14px;line-height:1.5"></div>
      <div class="cpc-box" style="display:none;margin-top:12px;width:100%;aspect-ratio:16/9;background:#000"></div>
      <div class="cpc-dbg" style="margin-top:8px;font:12px monospace;opacity:.7"></div>
    </div></ha-card>`;
    this._built = true;
  }

  _say(state, text) {
    this.setAttribute('data-state', state);
    const el = this.querySelector('.cpc-info');
    if (el) el.textContent = text;
  }

  /* Run once per distinct link; runs again if the link changes while the page stays open */
  _maybeRun() {
    if (!this._hass || !this._built || !this.isConnected || !this._config) return;
    if (location.search === this._key) return;
    this._key = location.search;
    const seq = (this._seq = (this._seq || 0) + 1);
    this._run(seq).catch((e) => {
      if (seq === this._seq) this._say('error', `Error: ${e && e.message ? e.message : e}`);
    });
  }

  /* Date and time of day in Home Assistant's time zone (matches the file labels) */
  _parts(epoch) {
    const tz = (this._hass.config && this._hass.config.time_zone) || undefined;
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const o = {};
    fmt.formatToParts(new Date(epoch * 1000)).forEach((p) => { o[p.type] = p.value; });
    return { y: +o.year, m: +o.month, d: +o.day, sod: +o.hour * 3600 + +o.minute * 60 + +o.second };
  }

  _browse(id) {
    return this._hass.callWS({ type: 'media_source/browse_media', media_content_id: id });
  }

  static _dayOf(node) {
    const m = String(node.media_content_id || '').match(/(\d{4})\|(\d{1,2})\|(\d{1,2})(?:\||$)/)
      || String(node.title || '').match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    return m ? [+m[1], +m[2], +m[3]] : null;
  }

  async _findDay(id, y, m, d, depth = 0, parts = 0) {
    const kids = (await this._browse(id)).children || [];
    const same = (a) => a && a[0] === y && a[1] === m && a[2] === d;
    const hit = kids.find((k) => same(ClipPlayerCard._dayOf(k)));
    if (hit || depth >= 3) return hit || null;
    for (const k of kids) {
      const t = String(k.title || '').trim();
      if (!k.can_expand) continue;
      if (parts === 2 && (t === String(d) || t === pad(d))) return k; // separate year / month / day folders
      const wanted = parts === 0 ? [String(y)] : [String(m), pad(m)];
      if (wanted.includes(t) && !ClipPlayerCard._dayOf(k)) {
        const found = await this._findDay(k.media_content_id, y, m, d, depth + 1, parts + 1);
        if (found) return found;
      }
    }
    return null;
  }

  async _hlsReady() {
    if (customElements.get('ha-hls-player')) return true;
    try {
      const helpers = await window.loadCardHelpers();
      helpers.createCardElement({ type: 'picture-entity', entity: this._config.entity || 'camera.none', camera_view: 'live' });
    } catch (_) { /* ignore: we wait for the element below */ }
    return Promise.race([
      customElements.whenDefined('ha-hls-player').then(() => true),
      sleep(8000).then(() => false),
    ]);
  }

  async _run(seq) {
    const stale = () => seq !== this._seq;
    const q = new URLSearchParams(location.search);
    const cam = q.get('cam') || this._config.camera;
    const t = Number(q.get('t'));
    const lead = q.has('lead') ? Number(q.get('lead')) : Number(this._config.lead);
    const box = this.querySelector('.cpc-box');
    box.textContent = '';
    box.style.display = 'none';
    clearInterval(this._dbgTimer);
    this.querySelector('.cpc-dbg').textContent = '';
    if (!cam || !t) {
      this._say('help', 'Open this page from a link like ?cam=Front&t=1765874933\n(cam = camera name in Media > Reolink, t = event time as Unix seconds)');
      return;
    }
    const want = t - lead; // the moment playback should start (Unix seconds)
    const p = this._parts(want);
    const ev = this._parts(t);
    const dayText = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    this._say('busy', `Looking for ${cam} at ${hms(p.sod)} on ${dayText} ...`);

    // 1. camera
    const cams = (await this._browse('media-source://reolink')).children || [];
    const lc = String(cam).toLowerCase();
    const camNode = cams.find((c) => String(c.title).toLowerCase() === lc)
      || cams.find((c) => String(c.title).toLowerCase().includes(lc));
    if (!camNode) throw new Error(`Camera "${cam}" not found. Available: ${cams.map((c) => c.title).join(', ')}`);

    // 2. resolution folder (if there is one)
    const kids = (await this._browse(camNode.media_content_id)).children || [];
    const resWord = String(this._config.resolution).toLowerCase();
    const resNode = kids.find((k) => String(k.title).toLowerCase().includes(resWord)
      && !/telephoto|autotrack/i.test(`${k.title} ${k.media_content_id}`));
    const startId = resNode ? resNode.media_content_id : camNode.media_content_id;

    // 3. day folder and files
    const day = await this._findDay(startId, p.y, p.m, p.d);
    if (stale()) return;
    if (!day) throw new Error(`No recordings found for ${dayText} (older than the NVR keeps, or none made).`);
    const files = ((await this._browse(day.media_content_id)).children || [])
      .filter((k) => k.can_play)
      .map((k) => {
        const m = String(k.title).match(LABEL_RE);
        if (!m) return null;
        return { id: k.media_content_id, label: String(k.title), start: +m[1] * 3600 + +m[2] * 60 + +m[3], dur: +m[4] * 3600 + +m[5] * 60 + +m[6] };
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);

    // 4. file covering the wanted moment, and the offset into it
    let file = files.find((f) => f.start <= p.sod && p.sod < f.start + f.dur + 1);
    let offset = file ? Math.max(0, p.sod - file.start) : 0;
    if (!file) {
      file = files.find((f) => f.start > p.sod && f.start - p.sod <= 60); // small gap between files
    }
    if (!file) throw new Error(`No recording covers ${hms(p.sod)} on ${dayText} (gap in recording, or the NVR is not recording).`);
    if (stale()) return;

    // 5. playable URL, then play at the offset
    const r = await this._hass.callWS({ type: 'media_source/resolve_media', media_content_id: file.id, expires: 3600 });
    if (stale()) return;
    const url = this._hass.hassUrl(r.url);
    const isHls = /mpegurl/i.test(r.mime_type || '') || /\.m3u8(\?|$)/i.test(r.url || '');
    box.style.display = 'block';
    const video = isHls ? await this._playHls(box, url) : this._playFile(box, url);
    if (stale()) return;
    if (this._config.debug) this._watch(box, video);
    if (video) {
      const seek = () => { try { video.currentTime = offset; } catch (_) { /* ignore */ } };
      if (video.readyState >= 1) seek(); else video.addEventListener('loadedmetadata', seek, { once: true });
    }
    this._say('playing',
      `${camNode.title}, file ${file.label}\n`
      + `Starting ${hms(offset)} into the file (${lead} s before the event at ${hms(ev.sod)}).`);
    this.setAttribute('data-offset', String(offset));
    this.setAttribute('data-file', file.label);
  }

  /* Status line under the video (for diagnosis; switch off with "debug: false") */
  _watch(box, video) {
    const out = this.querySelector('.cpc-dbg');
    const show = () => {
      const size = `box ${box.clientWidth}x${box.clientHeight}`;
      if (!video) { out.textContent = `${size} | no <video> element found inside the player`; return; }
      out.textContent = `${size} | video ${video.videoWidth}x${video.videoHeight} | ready ${video.readyState}/4 | `
        + `time ${Number(video.currentTime || 0).toFixed(1)} s | ${video.paused ? 'paused' : 'playing'}`
        + `${video.error ? ` | ERROR code ${video.error.code}` : ''}`;
    };
    show();
    this._dbgTimer = setInterval(show, 500);
  }

  _playFile(box, url) {
    const v = document.createElement('video');
    v.controls = true; v.autoplay = true; v.playsInline = true; v.muted = !!this._config.muted;
    v.style.cssText = 'display:block;width:100%;height:100%';
    v.src = url;
    box.appendChild(v);
    return v;
  }

  async _playHls(box, url) {
    if (!(await this._hlsReady())) throw new Error("Home Assistant's video player (ha-hls-player) did not load. Open any camera card once, then try again.");
    const el = document.createElement('ha-hls-player');
    el.hass = this._hass;
    el.controls = true; el.autoPlay = true; el.playsInline = true;
    el.muted = !!this._config.muted; // browsers usually block autoplay with sound
    el.fitMode = 'contain';
    el.url = url;
    el.style.cssText = 'display:block;width:100%;height:100%';
    box.appendChild(el);
    if (el.updateComplete) await el.updateComplete;
    // the real <video> lives inside the player's shadow DOM; wait until it exists
    for (let i = 0; i < 50; i += 1) {
      const v = el.shadowRoot && el.shadowRoot.querySelector('video');
      if (v) return v;
      await sleep(100);
    }
    return null;
  }
}

if (!customElements.get('clip-player-card')) customElements.define('clip-player-card', ClipPlayerCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: 'clip-player-card', name: 'Clip player', description: 'Plays a Reolink NVR recording from a link, starting before the event' });
