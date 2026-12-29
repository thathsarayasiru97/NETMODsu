(function () {
  const DATA_DIR = '/data/adb/netmodsu';
  const CTL = '/data/adb/modules/netmodsu/scripts/netmodsu.sh';
  const hasKsu = typeof window.ksu !== 'undefined' && typeof window.ksu.exec === 'function';

  let cbCounter = 0;
  function ksuExec(cmd) {
    if (!hasKsu) {
      return Promise.resolve({ errno: 0, stdout: '', stderr: '' });
    }
    return new Promise((resolve) => {
      const cbName = '__vp_cb_' + (++cbCounter);
      window[cbName] = function (errno, stdout, stderr) {
        delete window[cbName];
        resolve({ errno: Number(errno), stdout: String(stdout || ''), stderr: String(stderr || '') });
      };
      try {
        window.ksu.exec(cmd, '{}', cbName);
      } catch (e) {
        delete window[cbName];
        resolve({ errno: 1, stdout: '', stderr: String(e) });
      }
    });
  }

  function toBase64(str) {
    if (typeof TextEncoder !== 'undefined') {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }

  function showToast(msg) {
    if (hasKsu && typeof window.ksu.toast === 'function') {
      try { window.ksu.toast(msg); } catch (_) {}
    }
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // VLESS URI -> Xray JSON Converter
  function parseVlessUri(uri) {
    const raw = (uri || '').trim();
    if (!raw.startsWith('vless://')) {
      throw new Error('Link must start with vless://');
    }
    const hashIdx = raw.indexOf('#');
    const name = hashIdx !== -1 ? decodeURIComponent(raw.slice(hashIdx + 1)).trim() : '';
    const main = hashIdx !== -1 ? raw.slice(8, hashIdx) : raw.slice(8);
    const qIdx = main.indexOf('?');
    const authHost = qIdx !== -1 ? main.slice(0, qIdx) : main;
    const queryStr = qIdx !== -1 ? main.slice(qIdx + 1) : '';

    const atIdx = authHost.indexOf('@');
    if (atIdx === -1) throw new Error('Missing UUID@host in VLESS link');
    const uuid = decodeURIComponent(authHost.slice(0, atIdx));
    const hostPort = authHost.slice(atIdx + 1);

    let host = '';
    let port = 443;
    if (hostPort.startsWith('[')) {
      const endBracket = hostPort.indexOf(']');
      host = hostPort.slice(1, endBracket);
      const after = hostPort.slice(endBracket + 1);
      if (after.startsWith(':')) port = parseInt(after.slice(1), 10) || 443;
    } else {
      const colonIdx = hostPort.lastIndexOf(':');
      if (colonIdx !== -1) {
        host = hostPort.slice(0, colonIdx);
        port = parseInt(hostPort.slice(colonIdx + 1), 10) || 443;
      } else {
        host = hostPort;
      }
    }

    const params = new URLSearchParams(queryStr);
    const network = (params.get('type') || params.get('net') || 'tcp').toLowerCase();
    const security = (params.get('security') || 'none').toLowerCase();
    const encryption = params.get('encryption') || 'none';
    const flow = params.get('flow') || '';
    const sni = params.get('sni') || params.get('serverName') || '';
    const fp = params.get('fp') || 'chrome';
    const alpnRaw = params.get('alpn') || '';
    const hostHdr = params.get('host') || '';
    const path = params.get('path') || '/';
    const serviceName = params.get('serviceName') || '';
    const mode = params.get('mode') || 'gun';
    const pbk = params.get('pbk') || '';
    const sid = params.get('sid') || '';
    const spx = params.get('spx') || '/';
    const allowInsecure = params.get('allowInsecure') === '1' || params.get('allowInsecure') === 'true';
    const vcn = params.get('vcn') || params.get('verifyPeerCertByName') || '';
    const pcs = params.get('pcs') || params.get('pinnedPeerCertSha256') || '';

    const outboundSettings = {
      address: host,
      port: port,
      id: uuid,
      encryption: encryption
    };
    if (flow) outboundSettings.flow = flow;

    const XRAY_MARK = 33554432; // 0x02000000 (Android reserved fwmark bit 25; keeps netId bits 0-15 intact)
    const isIpLiteral = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':');

    const streamSettings = {
      network: network === 'http' ? 'xhttp' : network,
      security: security,
      sockopt: { mark: XRAY_MARK }
    };

    if (security === 'tls') {
      const effectiveSni = sni || hostHdr || host;
      streamSettings.tlsSettings = {
        serverName: effectiveSni,
        allowInsecure: allowInsecure,
        fingerprint: fp
      };
      if (vcn) {
        streamSettings.tlsSettings.verifyPeerCertByName = vcn;
      } else if (!isIpLiteral && !pcs && !allowInsecure && effectiveSni.toLowerCase() !== host.toLowerCase()) {
        streamSettings.tlsSettings.verifyPeerCertByName = effectiveSni + ',' + host;
      }
      if (pcs) {
        streamSettings.tlsSettings.pinnedPeerCertSha256 = pcs;
      }
      if (alpnRaw) {
        streamSettings.tlsSettings.alpn = alpnRaw.split(',').map((s) => s.trim()).filter(Boolean);
      }
    } else if (security === 'reality') {
      streamSettings.realitySettings = {
        serverName: sni || host,
        fingerprint: fp,
        publicKey: pbk,
        shortId: sid,
        spiderX: spx
      };
    }

    if (network === 'ws') {
      streamSettings.wsSettings = {
        path: path,
        headers: hostHdr ? { Host: hostHdr } : {}
      };
    } else if (network === 'grpc') {
      streamSettings.grpcSettings = {
        serviceName: serviceName,
        multiMode: mode === 'multi'
      };
    } else if (network === 'httpupgrade') {
      streamSettings.httpupgradeSettings = {
        path: path,
        host: hostHdr || sni || host
      };
    } else if (network === 'xhttp' || network === 'splithttp' || network === 'http') {
      streamSettings.xhttpSettings = {
        path: path,
        host: hostHdr || sni || host
      };
    }

    const dnsServers = isIpLiteral
      ? ['https://1.1.1.1/dns-query', '8.8.8.8']
      : [
          { address: '1.1.1.1', port: 53, domains: ['full:' + host], skipFallback: true },
          { address: '8.8.8.8', port: 53, domains: ['full:' + host], skipFallback: true, finalQuery: true },
          'https://1.1.1.1/dns-query',
          '8.8.8.8'
        ];

    const xrayConfig = {
      log: { access: 'none', error: DATA_DIR + '/xray.log', loglevel: 'warning' },
      dns: {
        tag: 'dns-in',
        queryStrategy: 'UseIPv4',
        servers: dnsServers
      },
      inbounds: [
        {
          tag: 'socks-in',
          port: 10808,
          listen: '127.0.0.1',
          protocol: 'socks',
          settings: { auth: 'noauth', udp: true }
        },
        {
          tag: 'tproxy-in',
          port: 12345,
          listen: '0.0.0.0',
          protocol: 'dokodemo-door',
          settings: { network: 'tcp,udp', followRedirect: true },
          sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] },
          streamSettings: { sockopt: { tproxy: 'tproxy' } }
        }
      ],
      outbounds: [
        {
          tag: 'proxy',
          protocol: 'vless',
          settings: outboundSettings,
          streamSettings: streamSettings
        },
        { tag: 'direct', protocol: 'freedom', streamSettings: { sockopt: { mark: XRAY_MARK } } },
        { tag: 'dns-out', protocol: 'dns', streamSettings: { sockopt: { mark: XRAY_MARK } } }
      ],
      routing: {
        domainStrategy: 'AsIs',
        rules: [
          { type: 'field', inboundTag: ['dns-in'], network: 'udp', port: 53, outboundTag: 'direct' },
          { type: 'field', inboundTag: ['dns-in'], network: 'tcp', port: 443, outboundTag: 'proxy' },
          { type: 'field', inboundTag: ['tproxy-in'], port: 53, outboundTag: 'dns-out' },
          { type: 'field', ip: ['geoip:private'], outboundTag: 'direct' },
          { type: 'field', outboundTag: 'proxy', network: 'tcp,udp' }
        ]
      }
    };

    return {
      id: 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name || (host + ':' + port),
      host: host,
      port: port,
      network: network,
      security: security,
      uri: raw,
      config: xrayConfig,
      pingMs: null
    };
  }

  function migrateVlessConfig(cfg) {
    if (!cfg || !Array.isArray(cfg.outbounds)) return false;
    const XRAY_MARK = 33554432; // 0x02000000
    let changed = false;
    let serverHost = '';

    cfg.outbounds.forEach((ob) => {
      if (!ob || typeof ob !== 'object') return;
      if (ob.protocol === 'vless' && ob.settings && Array.isArray(ob.settings.vnext) && ob.settings.vnext[0]) {
        const v = ob.settings.vnext[0];
        const u = Array.isArray(v.users) && v.users[0] ? v.users[0] : {};
        const flat = {
          address: v.address,
          port: v.port,
          id: u.id || '',
          encryption: u.encryption || 'none'
        };
        if (u.flow) flat.flow = u.flow;
        ob.settings = flat;
        changed = true;
      }
      if (ob.protocol === 'vless' && ob.settings && typeof ob.settings.address === 'string') {
        serverHost = ob.settings.address;
      }
      if (ob.tag === 'proxy' || ob.tag === 'direct' || ob.tag === 'dns-out') {
        ob.streamSettings = ob.streamSettings || {};
        ob.streamSettings.sockopt = ob.streamSettings.sockopt || {};
        if (ob.streamSettings.sockopt.mark === 255 || ob.streamSettings.sockopt.mark == null) {
          ob.streamSettings.sockopt.mark = XRAY_MARK;
          changed = true;
        }
      }
      if (ob.protocol === 'vless' && ob.streamSettings && ob.streamSettings.security === 'tls' && ob.streamSettings.tlsSettings) {
        const ts = ob.streamSettings.tlsSettings;
        const hostIsIp = !serverHost || /^(\d{1,3}\.){3}\d{1,3}$/.test(serverHost) || serverHost.includes(':');
        if (
          !hostIsIp &&
          typeof ts.serverName === 'string' &&
          ts.serverName &&
          ts.serverName.toLowerCase() !== serverHost.toLowerCase() &&
          !ts.verifyPeerCertByName &&
          !ts.pinnedPeerCertSha256 &&
          ts.allowInsecure !== true
        ) {
          ts.verifyPeerCertByName = ts.serverName + ',' + serverHost;
          changed = true;
        }
      }
    });

    const isIpLiteral = !serverHost || /^(\d{1,3}\.){3}\d{1,3}$/.test(serverHost) || serverHost.includes(':');
    const dnsHasLegacyLocal = cfg.dns && Array.isArray(cfg.dns.servers) &&
      cfg.dns.servers.some((s) => typeof s === 'string' && s.indexOf('https+local://') === 0);
    if (!cfg.dns || !cfg.dns.tag || dnsHasLegacyLocal) {
      cfg.dns = {
        tag: 'dns-in',
        queryStrategy: 'UseIPv4',
        servers: isIpLiteral
          ? ['https://1.1.1.1/dns-query', '8.8.8.8']
          : [
              { address: '1.1.1.1', port: 53, domains: ['full:' + serverHost], skipFallback: true },
              { address: '8.8.8.8', port: 53, domains: ['full:' + serverHost], skipFallback: true, finalQuery: true },
              'https://1.1.1.1/dns-query',
              '8.8.8.8'
            ]
      };
      changed = true;
    } else if (!isIpLiteral && cfg.dns && Array.isArray(cfg.dns.servers)) {
      const targetDomain = 'full:' + serverHost;
      let lastBootstrapIdx = -1;
      for (let i = 0; i < cfg.dns.servers.length; i++) {
        const s = cfg.dns.servers[i];
        if (s && typeof s === 'object' && Array.isArray(s.domains) && s.domains.indexOf(targetDomain) !== -1) {
          if (s.skipFallback !== true) {
            s.skipFallback = true;
            changed = true;
          }
          lastBootstrapIdx = i;
        }
      }
      if (lastBootstrapIdx !== -1) {
        const last = cfg.dns.servers[lastBootstrapIdx];
        if (last.finalQuery !== true) {
          last.finalQuery = true;
          changed = true;
        }
      }
    }

    if (cfg.routing) {
      if (cfg.routing.domainStrategy === 'IPIfNonMatch') {
        cfg.routing.domainStrategy = 'AsIs';
        changed = true;
      }
      if (Array.isArray(cfg.routing.rules)) {
        const hasDnsInRule = cfg.routing.rules.some(
          (r) => r && Array.isArray(r.inboundTag) && r.inboundTag.indexOf('dns-in') !== -1
        );
        if (!hasDnsInRule) {
          cfg.routing.rules.unshift(
            { type: 'field', inboundTag: ['dns-in'], network: 'udp', port: 53, outboundTag: 'direct' },
            { type: 'field', inboundTag: ['dns-in'], network: 'tcp', port: 443, outboundTag: 'proxy' }
          );
          changed = true;
        }
      }
    }

    const blockUsed = cfg.routing && Array.isArray(cfg.routing.rules) &&
      cfg.routing.rules.some((r) => r && r.outboundTag === 'block');
    if (!blockUsed) {
      const before = cfg.outbounds.length;
      cfg.outbounds = cfg.outbounds.filter((ob) => !(ob && ob.protocol === 'blackhole' && ob.tag === 'block'));
      if (cfg.outbounds.length !== before) changed = true;
    }

    return changed;
  }

  // State
  const state = {
    runtime: { active: false, enabled: true, mode: 'mobile_only', network: 'mobile', iface: 'rmnet_data0', xray_running: false, config_ready: false },
    settings: { mode: 'mobile_only', auto_boot: true, ipv6_mode: 'block', dns_mode: 'proxy', ping_url: 'https://cp.cloudflare.com/generate_204', hotspot_proxy: false, theme: 'auto' },
    profiles: [],
    activeProfileId: null,
    bypassUids: new Set(),
    apps: [],
    speedTimer: null
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function applyTheme(theme) {
    if (theme === 'dark' || theme === 'light') {
      document.documentElement.setAttribute('data-theme', theme);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  function renderDashboard() {
    const rt = state.runtime;
    const hero = $('hero-card');
    const sw = $('master-switch');
    sw.setAttribute('aria-checked', rt.enabled ? 'true' : 'false');

    hero.classList.remove('is-active', 'is-bypass');
    if (!rt.config_ready) {
      $('hero-title').textContent = 'Needs Profile';
      $('hero-subtitle').textContent = 'Import an unlocked vless:// link to start';
    } else if (rt.active) {
      hero.classList.add('is-active');
      $('hero-title').textContent = 'Protected';
      $('hero-subtitle').textContent = 'VLESS TPROXY active on ' + rt.iface;
    } else if (rt.enabled && rt.mode === 'mobile_only' && rt.network === 'wifi') {
      hero.classList.add('is-bypass');
      $('hero-title').textContent = 'Wi-Fi Bypassed';
      $('hero-subtitle').textContent = 'Waiting for Mobile Data to auto-connect';
    } else if (!rt.enabled) {
      $('hero-title').textContent = 'Paused';
      $('hero-subtitle').textContent = 'Tunnel paused via live toggle';
    } else {
      $('hero-title').textContent = 'Standby';
      $('hero-subtitle').textContent = 'Network: ' + rt.network + ' (' + rt.iface + ')';
    }

    const netNames = { mobile: 'Mobile Data', wifi: 'Wi-Fi', none: 'Offline', other: 'Other' };
    $('metric-network').textContent = (netNames[rt.network] || rt.network) + (rt.iface && rt.iface !== 'none' ? ' · ' + rt.iface : '');

    const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
    $('metric-node').textContent = activeProf ? activeProf.name : (rt.config_ready ? 'Custom Config' : 'None');
    $('unconfigured-card').classList.toggle('hidden', !!rt.config_ready);

    $('mode-mobile').classList.toggle('active', state.settings.mode === 'mobile_only');
    $('mode-always').classList.toggle('active', state.settings.mode === 'always');
  }

  function renderSettings() {
    const s = state.settings;
    $('set-autoboot').setAttribute('aria-checked', s.auto_boot ? 'true' : 'false');
    $('set-hotspot').setAttribute('aria-checked', s.hotspot_proxy ? 'true' : 'false');
    document.querySelectorAll('.ipv6-btn').forEach((b) => b.classList.toggle('active', b.dataset.ipv6 === s.ipv6_mode));
    document.querySelectorAll('.dns-btn').forEach((b) => b.classList.toggle('active', b.dataset.dns === s.dns_mode));
    applyTheme(s.theme);
  }

  function renderProfiles() {
    const list = $('profiles-list');
    $('profile-count').textContent = state.profiles.length + ' saved';
    list.innerHTML = '';

    if (state.profiles.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'm3-card';
      empty.innerHTML = '<p class="m3-body-sm">No VLESS profiles saved yet. Paste a <code>vless://</code> link above to begin.</p>';
      list.appendChild(empty);
      return;
    }

    state.profiles.forEach((p) => {
      const isSelected = p.id === state.activeProfileId;
      const item = document.createElement('div');
      item.className = 'profile-item' + (isSelected ? ' is-selected' : '');

      const latencyClass = p.pingMs == null ? '' : p.pingMs < 0 ? 'latency-bad' : p.pingMs < 180 ? 'latency-good' : p.pingMs < 400 ? 'latency-mid' : 'latency-bad';
      const latencyText = p.pingMs == null ? '--' : p.pingMs < 0 ? 'Timeout' : p.pingMs + ' ms';

      item.innerHTML = `
        <div class="profile-head">
          <div style="min-width:0">
            <div class="profile-name truncate">${escapeHtml(p.name)}</div>
            <div class="profile-meta truncate">${escapeHtml(p.host)}:${p.port} · ${escapeHtml(p.network.toUpperCase())} · ${escapeHtml(p.security.toUpperCase())}</div>
          </div>
          <span class="profile-latency ${latencyClass}">${latencyText}</span>
        </div>
        <div class="profile-actions">
          <button class="m3-btn ${isSelected ? 'm3-btn-tonal' : 'm3-btn-filled'}" data-act="activate">${isSelected ? 'Active' : 'Activate'}</button>
          <button class="m3-btn m3-btn-outlined" data-act="ping">Ping</button>
          <button class="m3-btn m3-btn-danger" data-act="delete">Delete</button>
        </div>
      `;

      item.querySelector('[data-act="activate"]').onclick = () => activateProfile(p);
      item.querySelector('[data-act="ping"]').onclick = () => pingProfile(p);
      item.querySelector('[data-act="delete"]').onclick = () => deleteProfile(p.id);
      list.appendChild(item);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function loadAll() {
    if (!hasKsu) {
      // Browser preview demo mode
      state.runtime = { active: true, enabled: true, mode: 'mobile_only', network: 'mobile', iface: 'rmnet_data0', xray_running: true, config_ready: state.profiles.length > 0 };
      renderDashboard();
      renderSettings();
      renderProfiles();
      return;
    }

    const [stRes, setRes, profRes, bypRes] = await Promise.all([
      ksuExec(`sh ${CTL} status`),
      ksuExec(`cat ${DATA_DIR}/settings.json 2>/dev/null`),
      ksuExec(`cat ${DATA_DIR}/profiles.json 2>/dev/null`),
      ksuExec(`cat ${DATA_DIR}/bypass_uids 2>/dev/null`)
    ]);

    try { state.runtime = JSON.parse(stRes.stdout.trim()); } catch (_) {}
    try { if (setRes.stdout.trim()) state.settings = Object.assign(state.settings, JSON.parse(setRes.stdout.trim())); } catch (_) {}
    try {
      if (profRes.stdout.trim()) {
        const parsed = JSON.parse(profRes.stdout.trim());
        if (Array.isArray(parsed)) state.profiles = parsed;
        else if (parsed && Array.isArray(parsed.profiles)) {
          state.profiles = parsed.profiles;
          state.activeProfileId = parsed.activeId || null;
        }
      }
    } catch (_) {}

    let migratedAny = false;
    state.profiles.forEach((p) => {
      if (p && p.config && migrateVlessConfig(p.config)) {
        migratedAny = true;
      }
    });
    if (migratedAny && hasKsu) {
      const payload = JSON.stringify({ activeId: state.activeProfileId, profiles: state.profiles });
      await ksuExec(`sh ${CTL} save-profiles-b64 '${toBase64(payload)}'`);
      const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
      if (activeProf && activeProf.config) {
        const cfgB64 = toBase64(JSON.stringify(activeProf.config));
        await ksuExec(`sh ${CTL} save-profile-cfg-b64 '${activeProf.id}' '${cfgB64}'`);
        const applyRes = await ksuExec(`sh ${CTL} save-config-b64 '${cfgB64}'`);
        if (applyRes.errno === 0) {
          const st2 = await ksuExec(`sh ${CTL} status`);
          try { state.runtime = JSON.parse(st2.stdout.trim()); } catch (_) {}
          showToast('Upgraded active profile DNS & routing');
        }
      }
    }

    state.bypassUids = new Set((bypRes.stdout || '').split(/\s+/).map((x) => x.trim()).filter(Boolean));
    renderDashboard();
    renderSettings();
    renderProfiles();
  }

  async function saveSettings() {
    renderDashboard();
    renderSettings();
    if (!hasKsu) return showToast('Settings saved');
    await ksuExec(`sh ${CTL} save-settings-b64 '${toBase64(JSON.stringify(state.settings))}'`);
    await loadAll();
    showToast('Settings applied');
  }

  async function persistProfiles() {
    const payload = JSON.stringify({ activeId: state.activeProfileId, profiles: state.profiles });
    if (hasKsu) {
      await ksuExec(`sh ${CTL} save-profiles-b64 '${toBase64(payload)}'`);
    }
    renderProfiles();
  }

  async function activateProfile(profile) {
    migrateVlessConfig(profile.config);
    state.activeProfileId = profile.id;
    await persistProfiles();
    if (hasKsu) {
      const cfgB64 = toBase64(JSON.stringify(profile.config));
      await ksuExec(`sh ${CTL} save-profile-cfg-b64 '${profile.id}' '${cfgB64}'`);
      const res = await ksuExec(`sh ${CTL} save-config-b64 '${cfgB64}'`);
      if (res.errno !== 0) {
        showToast('Config error: ' + (res.stdout || res.stderr));
        return;
      }
      await loadAll();
    } else {
      state.runtime.config_ready = true;
      renderDashboard();
    }
    showToast('Activated ' + profile.name);
  }

  async function pingProfile(profile) {
    migrateVlessConfig(profile.config);
    if (!hasKsu) {
      profile.pingMs = Math.floor(85 + Math.random() * 90);
      renderProfiles();
      return;
    }
    const cfgB64 = toBase64(JSON.stringify(profile.config));
    await ksuExec(`sh ${CTL} save-profile-cfg-b64 '${profile.id}' '${cfgB64}'`);
    const res = await ksuExec(`sh ${CTL} ping --profile=${profile.id}`);
    try {
      const d = JSON.parse(res.stdout.trim());
      profile.pingMs = d.ok ? d.latency_ms : -1;
    } catch (_) {
      profile.pingMs = -1;
    }
    await persistProfiles();
  }

  async function deleteProfile(id) {
    state.profiles = state.profiles.filter((p) => p.id !== id);
    if (state.activeProfileId === id) {
      state.activeProfileId = state.profiles[0] ? state.profiles[0].id : null;
    }
    await persistProfiles();
    showToast('Profile deleted');
  }

  // Event wiring
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  $('btn-go-profiles').addEventListener('click', () => {
    document.querySelector('.nav-item[data-tab="profiles"]').click();
  });

  $('btn-refresh').addEventListener('click', () => loadAll().then(() => showToast('Refreshed')));

  $('btn-theme').addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark' ||
      (!document.documentElement.getAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);
    state.settings.theme = isDark ? 'light' : 'dark';
    saveSettings();
  });

  $('master-switch').addEventListener('click', async () => {
    const next = !state.runtime.enabled;
    state.runtime.enabled = next;
    if (hasKsu) {
      const res = await ksuExec(`sh ${CTL} set-state ${next ? '1' : '0'}`);
      try { state.runtime = JSON.parse(res.stdout.trim()); } catch (_) {}
    } else {
      state.runtime.active = next && (state.settings.mode === 'always' || state.runtime.network === 'mobile');
    }
    renderDashboard();
    showToast(next ? 'VLESS Routing Enabled' : 'VLESS Routing Paused');
  });

  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.mode = btn.dataset.mode;
      saveSettings();
    });
  });

  $('btn-ping-now').addEventListener('click', async () => {
    const btn = $('btn-ping-now');
    btn.disabled = true;
    btn.textContent = 'Pinging...';
    if (!hasKsu) {
      setTimeout(() => {
        const ms = 114;
        $('ping-delay').textContent = ms + ' ms';
        $('ping-tcp').textContent = '39 ms';
        $('ping-ip').textContent = '104.28.14.9 · SIN';
        $('metric-ping').textContent = ms + ' ms';
        btn.disabled = false;
        btn.textContent = 'Ping Now';
      }, 350);
      return;
    }
    const res = await ksuExec(`sh ${CTL} ping --with-ip`);
    btn.disabled = false;
    btn.textContent = 'Ping Now';
    try {
      const d = JSON.parse(res.stdout.trim());
      if (d.ok) {
        $('ping-delay').textContent = d.latency_ms + ' ms';
        $('ping-tcp').textContent = d.connect_ms + ' ms';
        $('ping-ip').textContent = (d.exit_ip || '--') + (d.colo ? ' · ' + d.colo : '');
        $('metric-ping').textContent = d.latency_ms + ' ms';
      } else {
        $('ping-delay').textContent = 'Failed';
        showToast(d.error || 'Ping failed');
      }
    } catch (_) {
      $('ping-delay').textContent = 'Error';
    }
  });

  $('btn-import-vless').addEventListener('click', async () => {
    const input = $('vless-input');
    try {
      const prof = parseVlessUri(input.value);
      state.profiles.unshift(prof);
      input.value = '';
      await activateProfile(prof);
    } catch (e) {
      showToast(e.message || 'Invalid VLESS URI');
    }
  });

  $('btn-ping-all').addEventListener('click', async () => {
    for (const p of state.profiles) {
      await pingProfile(p);
    }
    showToast('Finished pinging all profiles');
  });

  function updateGauge(mbps) {
    const maxMbps = 150;
    const ratio = Math.min(1, Math.max(0, mbps / maxMbps));
    const offset = 270 - ratio * 270;
    $('gauge-arc').setAttribute('stroke-dashoffset', offset.toFixed(1));
    $('speed-main-val').textContent = Number(mbps).toFixed(1);
  }

  $('btn-run-speedtest').addEventListener('click', async () => {
    const btn = $('btn-run-speedtest');
    btn.disabled = true;
    btn.textContent = 'Testing...';
    $('speed-phase').textContent = 'Probing tunnel latency...';
    updateGauge(0);

    if (!hasKsu) {
      $('speed-phase').textContent = 'Measuring download throughput...';
      setTimeout(() => { updateGauge(64.8); $('speed-dl').textContent = '64.80 Mbps'; $('speed-ping').textContent = '112 ms'; $('speed-jitter').textContent = '7 ms'; }, 500);
      setTimeout(() => { $('speed-phase').textContent = 'Measuring upload throughput...'; updateGauge(28.4); $('speed-ul').textContent = '28.40 Mbps'; }, 1000);
      setTimeout(() => { $('speed-phase').textContent = 'Speedtest complete'; $('speed-colo').textContent = 'Exit: 104.28.14.9 · SIN'; btn.disabled = false; btn.textContent = 'Start Speedtest'; }, 1400);
      return;
    }

    await ksuExec(`sh ${CTL} speedtest-bg`);
    clearInterval(state.speedTimer);
    state.speedTimer = setInterval(async () => {
      const res = await ksuExec(`sh ${CTL} speedtest --status`);
      try {
        const d = JSON.parse(res.stdout.trim());
        if (d.ping_ms) $('speed-ping').textContent = d.ping_ms + ' ms';
        if (d.jitter_ms != null) $('speed-jitter').textContent = d.jitter_ms + ' ms';
        if (d.download_mbps) {
          $('speed-dl').textContent = d.download_mbps + ' Mbps';
          if (d.phase === 'download' || d.phase === 'done') updateGauge(d.download_mbps);
        }
        if (d.upload_mbps) {
          $('speed-ul').textContent = d.upload_mbps + ' Mbps';
          if (d.phase === 'upload') updateGauge(d.upload_mbps);
        }
        if (d.phase === 'ping') $('speed-phase').textContent = 'Probing latency & jitter...';
        if (d.phase === 'download') $('speed-phase').textContent = 'Testing download speed...';
        if (d.phase === 'upload') $('speed-phase').textContent = 'Testing upload speed...';
        if (d.status === 'done') {
          clearInterval(state.speedTimer);
          $('speed-phase').textContent = 'Speedtest complete';
          $('speed-colo').textContent = 'Exit: ' + (d.exit_ip || '--') + (d.colo ? ' · ' + d.colo : '');
          btn.disabled = false;
          btn.textContent = 'Start Speedtest';
        } else if (d.status === 'error') {
          clearInterval(state.speedTimer);
          $('speed-phase').textContent = d.error || 'Speedtest error';
          btn.disabled = false;
          btn.textContent = 'Start Speedtest';
        }
      } catch (_) {}
    }, 800);
  });

  $('set-autoboot').addEventListener('click', () => {
    state.settings.auto_boot = !state.settings.auto_boot;
    saveSettings();
  });

  $('set-hotspot').addEventListener('click', () => {
    state.settings.hotspot_proxy = !state.settings.hotspot_proxy;
    saveSettings();
  });

  document.querySelectorAll('.ipv6-btn').forEach((b) => {
    b.addEventListener('click', () => { state.settings.ipv6_mode = b.dataset.ipv6; saveSettings(); });
  });

  document.querySelectorAll('.dns-btn').forEach((b) => {
    b.addEventListener('click', () => { state.settings.dns_mode = b.dataset.dns; saveSettings(); });
  });

  $('btn-copy-qs').addEventListener('click', () => {
    const cmd = $('qs-cmd').textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(cmd).catch(() => {});
    showToast('Command copied');
  });

  function renderApps(filter) {
    const list = $('apps-list');
    list.innerHTML = '';
    const q = (filter || '').toLowerCase();
    const filtered = state.apps.filter((a) => !q || a.pkg.toLowerCase().includes(q));
    filtered.forEach((app) => {
      const row = document.createElement('label');
      row.className = 'app-row';
      const checked = state.bypassUids.has(app.uid);
      row.innerHTML = `<span class="truncate">${escapeHtml(app.pkg)} <small style="opacity:0.65">(${app.uid})</small></span><input type="checkbox" ${checked ? 'checked' : ''}/>`;
      row.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) state.bypassUids.add(app.uid);
        else state.bypassUids.delete(app.uid);
      });
      list.appendChild(row);
    });
  }

  $('btn-load-apps').addEventListener('click', async () => {
    if (!hasKsu) {
      state.apps = [
        { pkg: 'com.android.banking.demo', uid: '10241' },
        { pkg: 'com.whatsapp', uid: '10218' },
        { pkg: 'com.google.android.youtube', uid: '10194' }
      ];
    } else {
      const res = await ksuExec(`sh ${CTL} list-apps`);
      state.apps = (res.stdout || '').split('\n').map((line) => {
        const [pkg, uid] = line.split('|');
        return pkg && uid ? { pkg: pkg.trim(), uid: uid.trim() } : null;
      }).filter(Boolean);
    }
    $('app-search').classList.remove('hidden');
    $('btn-save-apps').classList.remove('hidden');
    renderApps('');
  });

  $('app-search').addEventListener('input', (e) => renderApps(e.target.value));

  $('btn-save-apps').addEventListener('click', async () => {
    const content = Array.from(state.bypassUids).join('\n') + '\n';
    if (hasKsu) {
      await ksuExec(`sh ${CTL} save-bypass-b64 '${toBase64(content)}'`);
    }
    showToast('Bypass rules applied');
  });

  $('btn-refresh-logs').addEventListener('click', async () => {
    if (!hasKsu) {
      $('logs-pre').textContent = '[boot] Starting NETMODsu service (auto_boot=true)\n[boot] Xray started\n[boot] TPROXY applied (mode=mobile_only iface=rmnet_data0)';
      return;
    }
    const res = await ksuExec(`sh ${CTL} logs`);
    $('logs-pre').textContent = res.stdout || '(empty)';
  });

  $('btn-clear-logs').addEventListener('click', async () => {
    if (hasKsu) await ksuExec(`sh ${CTL} clear-logs`);
    $('logs-pre').textContent = '(cleared)';
    showToast('Logs cleared');
  });

  // Debug Report Export & Device Folder Browser
  let pickerDir = '/sdcard';

  async function loadFolder(dir) {
    pickerDir = (dir || '/sdcard').replace(/\/+$/, '') || '/';
    $('picker-path').textContent = pickerDir;
    const list = $('folder-list');
    list.innerHTML = '';

    let dirs = [];
    if (!hasKsu) {
      dirs = pickerDir === '/sdcard' ? ['Download', 'Documents', 'NETMODsu'] : ['Logs'];
    } else {
      const res = await ksuExec(`sh ${CTL} list-dirs-b64 '${toBase64(pickerDir)}'`);
      dirs = (res.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
    }

    if (dirs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'm3-body-sm';
      empty.textContent = 'No subfolders here';
      list.appendChild(empty);
      return;
    }

    dirs.forEach((name) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-row';
      btn.innerHTML = `<span class="truncate">/${escapeHtml(name)}</span><span style="opacity:0.6">Open</span>`;
      btn.addEventListener('click', () => {
        const next = (pickerDir === '/' ? '' : pickerDir) + '/' + name;
        loadFolder(next);
      });
      list.appendChild(btn);
    });
  }

  $('btn-browse-folder').addEventListener('click', () => {
    const startDir = $('debug-folder').value.trim() || '/sdcard';
    $('folder-picker').classList.remove('hidden');
    loadFolder(startDir);
  });

  $('btn-folder-up').addEventListener('click', () => {
    if (pickerDir === '/' || pickerDir === '/sdcard') {
      loadFolder('/sdcard');
      return;
    }
    const idx = pickerDir.lastIndexOf('/');
    loadFolder(idx > 0 ? pickerDir.slice(0, idx) : '/');
  });

  document.querySelectorAll('.folder-quick').forEach((btn) => {
    btn.addEventListener('click', () => loadFolder(btn.dataset.dir));
  });

  $('btn-select-folder').addEventListener('click', () => {
    $('debug-folder').value = pickerDir;
    $('folder-picker').classList.add('hidden');
    showToast('Folder selected: ' + pickerDir);
  });

  $('btn-close-folder').addEventListener('click', () => {
    $('folder-picker').classList.add('hidden');
  });

  $('btn-export-debug').addEventListener('click', async () => {
    const targetDir = $('debug-folder').value.trim() || '/sdcard/Download';
    const btn = $('btn-export-debug');
    const statusEl = $('debug-export-status');
    btn.disabled = true;
    btn.textContent = 'Collecting...';
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Running diagnostics and saving report...';

    if (!hasKsu) {
      const sample = 'NETMODsu Debug Report (Preview)\nTarget folder: ' + targetDir + '\nMode: ' + state.settings.mode + '\n';
      const blob = new Blob([sample], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'netmodsu-debug-preview.txt';
      a.click();
      URL.revokeObjectURL(url);
      btn.disabled = false;
      btn.textContent = 'Save Debug Log (.txt)';
      statusEl.textContent = 'Downloaded netmodsu-debug-preview.txt';
      return;
    }

    const res = await ksuExec(`sh ${CTL} collect-debug-b64 '${toBase64(targetDir)}'`);
    btn.disabled = false;
    btn.textContent = 'Save Debug Log (.txt)';

    try {
      const d = JSON.parse((res.stdout || '').trim());
      if (d.ok) {
        const kb = (Number(d.bytes || 0) / 1024).toFixed(1);
        statusEl.textContent = 'Saved: ' + d.file + ' (' + kb + ' KB)';
        showToast('Debug report saved');
      } else {
        statusEl.textContent = 'Failed: ' + (d.error || 'Unknown error');
        showToast(d.error || 'Export failed');
      }
    } catch (_) {
      statusEl.textContent = 'Failed: ' + (res.stdout || res.stderr || 'Script error');
      showToast('Export failed');
    }
  });

  loadAll();
})();
