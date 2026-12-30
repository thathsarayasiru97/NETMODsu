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
      policy: {
        levels: {
          '0': defaultPolicyLevel()
        }
      },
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

    if (!cfg.policy) {
      cfg.policy = {
        levels: {
          '0': defaultPolicyLevel()
        }
      };
      changed = true;
    }

    return changed;
  }

  // State
  const state = {
    runtime: { active: false, enabled: true, mode: 'mobile_only', network: 'mobile', iface: 'rmnet_data0', xray_running: false, config_ready: false, variant: 'arm64' },
    settings: { mode: 'mobile_only', auto_boot: true, ipv6_mode: 'block', dns_mode: 'proxy', ping_url: 'https://cp.cloudflare.com/generate_204', hotspot_proxy: false, health_check: true, auto_failover: true, theme: 'auto' },
    profiles: [],
    activeProfileId: null,
    bypassUids: new Set(),
    hotspotClients: [],
    apps: [],
    appsOnlySelected: false,
    renamingProfileId: null,
    editingProfileId: null,
    speedHistory: [],
    statsTimer: null,
    statsLive: false,
    logSource: 'all',
    logSeverity: 'all',
    rawLogs: '',
    logsTimer: null,
    logsLive: false,
    speedTimer: null,
    isLoadingAll: false,
    usageOffsetTcp: 0,
    usageOffsetUdp: 0,
    usageResetTime: 0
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

  const isPcBuild = () => !!(state.runtime && state.runtime.variant === 'x86_64');

  function defaultPolicyLevel() {
    return isPcBuild()
      ? { handshake: 10, connIdle: 300, uplinkOnly: 5, downlinkOnly: 10 }
      : { handshake: 8, connIdle: 120, uplinkOnly: 2, downlinkOnly: 5 };
  }

  function renderDashboard() {
    const rt = state.runtime;
    const pc = isPcBuild();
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
    } else if (!pc && rt.enabled && rt.mode === 'mobile_only' && (rt.network === 'wifi' || rt.network === 'ethernet')) {
      hero.classList.add('is-bypass');
      $('hero-title').textContent = rt.network === 'ethernet' ? 'LAN Bypassed' : 'Wi-Fi Bypassed';
      $('hero-subtitle').textContent = 'Waiting for Mobile Data to auto-connect';
    } else if (!rt.enabled) {
      $('hero-title').textContent = 'Paused';
      $('hero-subtitle').textContent = 'Tunnel paused via live toggle';
    } else {
      $('hero-title').textContent = 'Standby';
      $('hero-subtitle').textContent = 'Network: ' + rt.network + ' (' + rt.iface + ')';
    }

    const netNames = { mobile: 'Mobile Data', wifi: 'Wi-Fi', ethernet: 'Ethernet', none: 'Offline', other: 'Other' };
    $('metric-network').textContent = (netNames[rt.network] || rt.network) + (rt.iface && rt.iface !== 'none' ? ' · ' + rt.iface : '');

    const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
    $('metric-node').textContent = activeProf ? activeProf.name : (rt.config_ready ? 'Custom Config' : 'None');
    $('unconfigured-card').classList.toggle('hidden', !!rt.config_ready);

    const modeCard = $('routing-mode-card');
    if (modeCard) modeCard.classList.toggle('hidden', pc);

    $('mode-mobile').classList.toggle('active', state.settings.mode === 'mobile_only');
    $('mode-always').classList.toggle('active', state.settings.mode === 'always');
  }

  function updateBypassSummary() {
    const el = $('bypass-count');
    if (!el) return;
    const n = state.bypassUids.size;
    el.textContent = n > 0 ? n + ' app' + (n === 1 ? '' : 's') + ' bypassed (e.g., banking apps)' : 'Selected apps bypass VLESS (e.g., banking apps)';
  }

  function renderSettings() {
    const s = state.settings;
    $('set-autoboot').setAttribute('aria-checked', s.auto_boot ? 'true' : 'false');
    $('set-hotspot').setAttribute('aria-checked', s.hotspot_proxy ? 'true' : 'false');
    $('set-healthcheck').setAttribute('aria-checked', s.health_check !== false ? 'true' : 'false');
    const autoFoEl = $('set-autofailover');
    if (autoFoEl) autoFoEl.setAttribute('aria-checked', s.auto_failover !== false ? 'true' : 'false');
    const pingInput = $('set-ping-url');
    if (pingInput && document.activeElement !== pingInput) {
      pingInput.value = s.ping_url || 'https://cp.cloudflare.com/generate_204';
    }
    document.querySelectorAll('.ipv6-btn').forEach((b) => b.classList.toggle('active', b.dataset.ipv6 === s.ipv6_mode));
    document.querySelectorAll('.dns-btn').forEach((b) => b.classList.toggle('active', b.dataset.dns === s.dns_mode));
    updateBypassSummary();
    applyTheme(s.theme);
  }

  function renderHotspotClients(clients) {
    const listEl = $('hotspot-devices-list');
    const countEl = $('hotspot-client-count');
    if (!listEl) return;

    const arr = Array.isArray(clients) ? clients : [];
    const activeCount = arr.filter((c) => c.status === 'connected').length;

    if (countEl) {
      if (arr.length === 0) {
        countEl.textContent = state.settings.hotspot_proxy ? '0 devices (Hotspot active)' : '0 devices (Tethering idle)';
      } else {
        countEl.textContent = `${activeCount} connected · ${arr.length} total`;
      }
    }

    if (arr.length === 0) {
      listEl.innerHTML = '<div class="hotspot-empty">' +
        (state.settings.hotspot_proxy ? 'No client devices currently connected to hotspot' : 'Hotspot proxying is disabled. Enable in Settings to route tethered clients.') +
        '</div>';
      return;
    }

    listEl.innerHTML = '';
    arr.forEach((dev) => {
      const item = document.createElement('div');
      item.className = 'hotspot-device-item';

      const statusClass = dev.status === 'connected' ? 'connected' : (dev.status === 'idle' ? 'idle' : 'stale');
      const statusLabel = dev.status === 'connected' ? 'Active' : (dev.status === 'idle' ? 'Idle' : 'Stale');

      item.innerHTML = `
        <div class="hotspot-device-main">
          <div class="hotspot-device-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="5" y="2" width="14" height="20" rx="2" ry="2"/>
              <line x1="12" y1="18" x2="12.01" y2="18"/>
            </svg>
          </div>
          <div class="hotspot-device-details">
            <span class="hotspot-device-name">${escapeHtml(dev.hostname || 'Client Device')}</span>
            <div class="hotspot-device-meta">
              <span><strong>IP:</strong> ${escapeHtml(dev.ip || '--')}</span>
              <span><strong>MAC:</strong> ${escapeHtml(dev.mac || '--')}</span>
              <span><strong>Iface:</strong> ${escapeHtml(dev.iface || 'wlan')}</span>
            </div>
          </div>
        </div>
        <span class="hotspot-device-badge ${statusClass}">${statusLabel}</span>
      `;
      listEl.appendChild(item);
    });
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
      const isRenaming = p.id === state.renamingProfileId;
      const item = document.createElement('div');
      item.className = 'profile-item' + (isSelected ? ' is-selected' : '');

      const latencyClass = p.pingMs == null ? '' : p.pingMs < 0 ? 'latency-bad' : p.pingMs < 180 ? 'latency-good' : p.pingMs < 400 ? 'latency-mid' : 'latency-bad';
      const latencyText = p.pingMs == null ? '--' : p.pingMs < 0 ? 'Timeout' : p.pingMs + ' ms';

      if (isRenaming) {
        item.innerHTML = `
          <div class="inline-rename-row">
            <input class="m3-input" type="text" data-rename-input value="${escapeHtml(p.name)}" aria-label="Profile name" />
            <button class="m3-btn m3-btn-filled" data-act="rename-save">Save</button>
            <button class="m3-btn m3-btn-outlined" data-act="rename-cancel">Cancel</button>
          </div>
        `;
        const inputEl = item.querySelector('[data-rename-input]');
        const saveRename = async () => {
          const nextName = inputEl.value.trim();
          if (nextName) p.name = nextName;
          state.renamingProfileId = null;
          await persistProfiles();
          renderDashboard();
          if (nextName) showToast('Renamed profile');
        };
        item.querySelector('[data-act="rename-save"]').onclick = saveRename;
        item.querySelector('[data-act="rename-cancel"]').onclick = () => { state.renamingProfileId = null; renderProfiles(); };
        inputEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') saveRename();
          if (e.key === 'Escape') { state.renamingProfileId = null; renderProfiles(); }
        });
        list.appendChild(item);
        setTimeout(() => { inputEl.focus(); inputEl.select(); }, 0);
        return;
      }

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
          <button class="m3-btn m3-btn-outlined" data-act="edit">Edit</button>
          <button class="m3-btn m3-btn-outlined" data-act="rename">Rename</button>
          ${p.uri ? '<button class="m3-btn m3-btn-outlined" data-act="copy">Copy</button>' : ''}
          <button class="m3-btn m3-btn-danger" data-act="delete">Delete</button>
        </div>
      `;

      item.querySelector('[data-act="activate"]').onclick = () => activateProfile(p);
      item.querySelector('[data-act="ping"]').onclick = () => pingProfile(p);
      item.querySelector('[data-act="edit"]').onclick = () => openProfileEditor(p);
      item.querySelector('[data-act="rename"]').onclick = () => { state.renamingProfileId = p.id; renderProfiles(); };
      const copyBtn = item.querySelector('[data-act="copy"]');
      if (copyBtn) {
        copyBtn.onclick = () => {
          if (navigator.clipboard) navigator.clipboard.writeText(p.uri).catch(() => {});
          showToast('Copied VLESS URI');
        };
      }
      item.querySelector('[data-act="delete"]').onclick = () => deleteProfile(p.id);
      list.appendChild(item);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function parseUiBundle(raw) {
    const out = { runtime: '', settings: '', profiles: '', bypass: '', speedtest: '', history: '', stats: '', hotspot_clients: '' };
    const map = [
      ['___RUNTIME___', 'runtime'],
      ['___SETTINGS___', 'settings'],
      ['___PROFILES___', 'profiles'],
      ['___BYPASS___', 'bypass'],
      ['___SPEEDTEST___', 'speedtest'],
      ['___HISTORY___', 'history'],
      ['___STATS___', 'stats'],
      ['___HOTSPOT_CLIENTS___', 'hotspot_clients']
    ];
    let curKey = null;
    const buf = [];
    const flush = () => {
      if (curKey) out[curKey] = buf.join('\n').trim();
      buf.length = 0;
    };
    String(raw || '').replace(/\r/g, '').split('\n').forEach((line) => {
      const marker = map.find(([m]) => line.trim() === m);
      if (marker) {
        flush();
        curKey = marker[1];
      } else if (curKey) {
        buf.push(line);
      }
    });
    flush();
    return out;
  }

  function renderStatsObj(d) {
    if (!d || !d.ok) return;
    $('stat-uptime').textContent = d.xray_pid ? formatDuration(d.uptime_sec) : 'Stopped';
    $('stat-ram').textContent = d.rss_kb ? (Number(d.rss_kb) / 1024).toFixed(1) + ' MB' : '--';
    $('stat-sockets').textContent = d.xray_pid ? String(d.sockets || 0) : '0';
    $('stat-traffic').textContent = formatBytes(d.tproxy_bytes || 0);

    const tcpRaw = Number(d.tproxy_tcp_bytes || 0);
    const udpRaw = Number(d.tproxy_udp_bytes || 0);
    const tcpNet = Math.max(0, tcpRaw - state.usageOffsetTcp);
    const udpNet = Math.max(0, udpRaw - state.usageOffsetUdp);
    const totalNet = tcpNet + udpNet;

    $('usage-dl').textContent = formatBytes(Math.round(totalNet * 0.75));
    $('usage-ul').textContent = formatBytes(Math.round(totalNet * 0.25));
    $('usage-tcp').textContent = formatBytes(tcpNet);
    $('usage-udp').textContent = formatBytes(udpNet);
  }

  async function loadAll() {
    if (state.isLoadingAll) return;
    state.isLoadingAll = true;
    try {
      if (!hasKsu) {
        // Browser preview demo mode
        state.runtime = { active: true, enabled: true, mode: 'mobile_only', network: 'mobile', iface: 'rmnet_data0', xray_running: true, config_ready: state.profiles.length > 0 };
        renderDashboard();
        renderSettings();
        renderProfiles();
        renderSpeedHistory();
        renderHotspotClients([
          { ip: '192.168.43.45', mac: '02:11:22:33:44:55', hostname: 'Pixel-8-Pro', iface: 'wlan1', status: 'connected' },
          { ip: '192.168.43.12', mac: '06:22:33:44:55:66', hostname: 'Galaxy-Tab', iface: 'wlan1', status: 'connected' }
        ]);
        loadStats();
        return;
      }

      const bundleRes = await ksuExec(`sh ${CTL} ui-bundle`);
      const parts = parseUiBundle(bundleRes.stdout);

      try { if (parts.runtime) state.runtime = JSON.parse(parts.runtime); } catch (_) {}
      try { if (parts.settings) state.settings = Object.assign(state.settings, JSON.parse(parts.settings)); } catch (_) {}
      if (isPcBuild()) state.settings.mode = 'always';
      try {
        if (parts.profiles) {
          const parsed = JSON.parse(parts.profiles);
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
            try {
              const ad = JSON.parse((applyRes.stdout || '').trim());
              if (ad && ad.runtime) state.runtime = ad.runtime;
            } catch (_) {}
            showToast('Upgraded active profile DNS & routing');
          }
        }
      }

      state.bypassUids = new Set((parts.bypass || '').split(/\s+/).map((x) => x.trim()).filter(Boolean));
      try {
        if (parts.history) {
          const h = JSON.parse(parts.history);
          if (Array.isArray(h)) state.speedHistory = h.slice(0, 10);
        }
      } catch (_) {}
      try {
        if (parts.speedtest) {
          const spd = JSON.parse(parts.speedtest);
          applySpeedtestData(spd, true);
        }
      } catch (_) {}
      try {
        if (parts.stats) {
          renderStatsObj(JSON.parse(parts.stats));
        }
      } catch (_) {}
      try {
        if (parts.hotspot_clients) {
          const hc = JSON.parse(parts.hotspot_clients);
          if (Array.isArray(hc)) state.hotspotClients = hc;
        }
      } catch (_) {}
      renderDashboard();
      renderSettings();
      renderProfiles();
      renderSpeedHistory();
      renderHotspotClients(state.hotspotClients);
    } finally {
      state.isLoadingAll = false;
    }
  }

  async function saveSettings(skipSync) {
    renderDashboard();
    renderSettings();
    if (!hasKsu) return showToast('Settings saved');
    const suffix = skipSync ? ' skip-sync' : '';
    const res = await ksuExec(`sh ${CTL} save-settings-b64 '${toBase64(JSON.stringify(state.settings))}'${suffix}`);
    if (res.errno === 0 && res.stdout) {
      try {
        const rt = JSON.parse(res.stdout.trim());
        if (rt && typeof rt.active === 'boolean') state.runtime = rt;
      } catch (_) {}
      renderDashboard();
    }
    showToast(skipSync ? 'Saved' : 'Settings applied');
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
      try {
        const d = JSON.parse((res.stdout || '').trim());
        if (d && d.runtime) state.runtime = d.runtime;
      } catch (_) {}
      renderDashboard();
      loadStats();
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
    const wasActive = state.activeProfileId === id;
    state.profiles = state.profiles.filter((p) => p.id !== id);
    if (state.renamingProfileId === id) state.renamingProfileId = null;
    if (wasActive) {
      const next = state.profiles[0] || null;
      state.activeProfileId = next ? next.id : null;
      if (next) {
        await activateProfile(next);
        showToast('Deleted active profile; switched to ' + next.name);
        return;
      }
    }
    await persistProfiles();
    renderDashboard();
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
    saveSettings(true);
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

  $('btn-reload-xray').addEventListener('click', async () => {
    const btn = $('btn-reload-xray');
    btn.disabled = true;
    btn.textContent = 'Reloading...';
    if (hasKsu) {
      await ksuExec(`sh ${CTL} reload-xray`);
      await loadAll();
    }
    btn.disabled = false;
    btn.textContent = 'Reload';
    showToast('Xray reloaded');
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
        $('ping-tcp').textContent = '--';
        $('ping-ip').textContent = '--';
        $('metric-ping').textContent = 'Fail';
        showToast(d.error || 'Ping failed');
      }
    } catch (_) {
      $('ping-delay').textContent = 'Error';
      $('ping-tcp').textContent = '--';
      $('ping-ip').textContent = '--';
    }
  });

  $('btn-import-vless').addEventListener('click', async () => {
    const input = $('vless-input');
    const lines = (input.value || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      showToast('Paste a vless:// link first');
      return;
    }
    const imported = [];
    let failed = 0;
    for (const line of lines) {
      try {
        imported.push(parseVlessUri(line));
      } catch (_) {
        failed++;
      }
    }
    if (imported.length === 0) {
      showToast('No valid vless:// links found');
      return;
    }
    for (let i = imported.length - 1; i >= 0; i--) {
      state.profiles.unshift(imported[i]);
    }
    input.value = '';
    if (imported.length === 1 || !state.activeProfileId) {
      await activateProfile(imported[0]);
      if (imported.length > 1) {
        showToast('Imported ' + imported.length + ' profiles' + (failed ? ' (' + failed + ' skipped)' : ''));
      }
    } else {
      await persistProfiles();
      showToast('Imported ' + imported.length + ' profiles' + (failed ? ' (' + failed + ' skipped)' : ''));
    }
  });

  $('btn-ping-all').addEventListener('click', async () => {
    const btn = $('btn-ping-all');
    if (state.profiles.length === 0) return showToast('No profiles to ping');
    btn.disabled = true;
    const total = state.profiles.length;
    for (let i = 0; i < total; i++) {
      btn.textContent = 'Pinging ' + (i + 1) + '/' + total + '...';
      await pingProfile(state.profiles[i]);
    }
    btn.disabled = false;
    btn.textContent = 'Ping All';
    showToast('Finished pinging all profiles');
  });

  $('btn-sort-profiles').addEventListener('click', async () => {
    if (state.profiles.length < 2) return;
    state.profiles.sort((a, b) => {
      const av = a.pingMs == null ? 999999 : a.pingMs < 0 ? 1000000 : a.pingMs;
      const bv = b.pingMs == null ? 999999 : b.pingMs < 0 ? 1000000 : b.pingMs;
      return av - bv;
    });
    await persistProfiles();
    showToast('Sorted fastest profiles first');
  });

  function updateGauge(mbps) {
    const maxMbps = 150;
    const ratio = Math.min(1, Math.max(0, mbps / maxMbps));
    const offset = 270 - ratio * 270;
    $('gauge-arc').setAttribute('stroke-dashoffset', offset.toFixed(1));
    $('speed-main-val').textContent = Number(mbps).toFixed(1);
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec || 0)));
    if (s <= 0) return '--';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + (s % 60) + 's';
    return s + 's';
  }

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (!Number.isFinite(b) || b <= 0) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
    return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  async function loadStats() {
    if (!hasKsu) {
      $('stat-uptime').textContent = '1h 24m';
      $('stat-ram').textContent = '28.4 MB';
      $('stat-sockets').textContent = '14';
      $('stat-traffic').textContent = '64.2 MB';
      return;
    }
    const res = await ksuExec(`sh ${CTL} stats`);
    try {
      const d = JSON.parse((res.stdout || '').trim());
      renderStatsObj(d);
    } catch (_) {}
  }

  $('btn-stats-refresh').addEventListener('click', () => loadStats().then(() => showToast('Stats updated')));
  
  // Auto-start live stats monitoring by default so data usage is live
  state.statsLive = true;
  const liveBtn = $('btn-stats-live');
  if (liveBtn) {
    liveBtn.classList.add('active');
    liveBtn.setAttribute('aria-pressed', 'true');
  }
  state.statsTimer = setInterval(() => {
    if (document.visibilityState === 'visible') loadStats();
  }, 3000);

  $('btn-stats-live').addEventListener('click', () => {
    state.statsLive = !state.statsLive;
    const btn = $('btn-stats-live');
    btn.classList.toggle('active', state.statsLive);
    btn.setAttribute('aria-pressed', state.statsLive ? 'true' : 'false');
    clearInterval(state.statsTimer);
    state.statsTimer = null;
    if (state.statsLive) {
      loadStats();
      state.statsTimer = setInterval(() => {
        if (document.visibilityState === 'visible') loadStats();
      }, 3000);
    }
  });

  function renderSpeedHistory() {
    const chart = $('speed-history-chart');
    const list = $('speed-history-list');
    const countEl = $('speed-history-count');
    if (!chart || !list) return;
    chart.innerHTML = '';
    list.innerHTML = '';
    const hist = Array.isArray(state.speedHistory) ? state.speedHistory : [];
    countEl.textContent = hist.length > 0 ? hist.length + ' of 10 runs saved' : 'Last 10 runs saved on device';
    if (hist.length === 0) {
      chart.innerHTML = '<span class="m3-body-sm" style="margin:auto">Run a speedtest to start tracking results</span>';
      return;
    }
    const maxDl = Math.max(1, ...hist.map((h) => Number(h.download_mbps || 0)));
    hist.slice(0, 10).reverse().forEach((h) => {
      const dl = Number(h.download_mbps || 0);
      const pct = Math.max(6, Math.round((dl / maxDl) * 100));
      const col = document.createElement('div');
      col.className = 'history-bar-col';
      col.title = (h.node || 'Node') + ': ' + dl.toFixed(1) + ' Mbps';
      col.innerHTML = `<div class="history-bar" style="height:${pct}%"></div><span class="history-bar-lbl">${dl.toFixed(0)}</span>`;
      chart.appendChild(col);
    });
    hist.slice(0, 10).forEach((h) => {
      const row = document.createElement('div');
      row.className = 'history-row';
      const tsStr = h.timestamp ? new Date(Number(h.timestamp) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--';
      row.innerHTML = `
        <div class="history-row-main">
          <span class="truncate" style="font-weight:600">${escapeHtml(h.node || 'Active Node')}</span>
          <span class="m3-body-sm">${escapeHtml(tsStr)}${h.colo ? ' · ' + escapeHtml(h.colo) : ''} · ${escapeHtml(String(h.ping_ms || '--'))} ms</span>
        </div>
        <div class="history-row-metrics">
          <div>↓ ${escapeHtml(String(h.download_mbps ?? '0.00'))}</div>
          <div class="m3-body-sm">↑ ${escapeHtml(String(h.upload_mbps ?? '0.00'))}</div>
        </div>
      `;
      list.appendChild(row);
    });
  }

  async function recordSpeedtestHistory(d) {
    if (!d || d.status !== 'done') return;
    const ts = Number(d.timestamp || Math.floor(Date.now() / 1000));
    if (state.speedHistory.some((h) => Number(h.timestamp) === ts)) return;
    const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
    const entry = {
      timestamp: ts,
      node: activeProf ? activeProf.name : 'Custom Config',
      download_mbps: d.download_mbps || '0.00',
      upload_mbps: d.upload_mbps || '0.00',
      ping_ms: d.ping_ms || 0,
      jitter_ms: d.jitter_ms || 0,
      exit_ip: d.exit_ip || '',
      colo: d.colo || ''
    };
    state.speedHistory.unshift(entry);
    state.speedHistory = state.speedHistory.slice(0, 10);
    renderSpeedHistory();
    if (hasKsu) {
      await ksuExec(`sh ${CTL} save-speedtest-history-b64 '${toBase64(JSON.stringify(state.speedHistory))}'`);
    }
  }

  $('btn-clear-speed-history').addEventListener('click', async () => {
    state.speedHistory = [];
    renderSpeedHistory();
    if (hasKsu) {
      await ksuExec(`sh ${CTL} save-speedtest-history-b64 '${toBase64('[]')}'`);
    }
    showToast('Speedtest history cleared');
  });

  function applySpeedtestData(d, fromLoad) {
    if (!d || typeof d !== 'object') return;
    const btn = $('btn-run-speedtest');
    if (d.ping_ms) $('speed-ping').textContent = d.ping_ms + ' ms';
    if (d.jitter_ms != null) $('speed-jitter').textContent = d.jitter_ms + ' ms';
    if (d.download_mbps != null) {
      $('speed-dl').textContent = d.download_mbps + ' Mbps';
      if (d.phase === 'download' || d.phase === 'done') updateGauge(d.download_mbps);
    }
    if (d.upload_mbps != null) {
      $('speed-ul').textContent = d.upload_mbps + ' Mbps';
      if (d.phase === 'upload') updateGauge(d.upload_mbps);
    }
    if (d.phase === 'ping') $('speed-phase').textContent = 'Probing latency & jitter...';
    if (d.phase === 'download') $('speed-phase').textContent = 'Testing download speed...';
    if (d.phase === 'upload') $('speed-phase').textContent = 'Testing upload speed...';
    if (d.status === 'done') {
      clearInterval(state.speedTimer);
      state.speedTimer = null;
      document.querySelector('.speed-card')?.classList.remove('is-testing');
      document.querySelector('.gauge-wrap')?.classList.remove('is-testing');
      $('speed-phase').textContent = fromLoad ? 'Last recorded result' : 'Speedtest complete';
      const coloText = d.exit_ip ? 'Exit: ' + d.exit_ip + (d.colo ? ' · ' + d.colo : '') : 'Server: Cloudflare Speed Edge';
      $('speed-colo').textContent = coloText;
      btn.disabled = false;
      btn.textContent = 'Start Speedtest';
      if (!fromLoad) recordSpeedtestHistory(d);
    } else if (d.status === 'error') {
      clearInterval(state.speedTimer);
      state.speedTimer = null;
      document.querySelector('.speed-card')?.classList.remove('is-testing');
      document.querySelector('.gauge-wrap')?.classList.remove('is-testing');
      $('speed-phase').textContent = d.error || 'Speedtest error';
      btn.disabled = false;
      btn.textContent = 'Start Speedtest';
    } else if (d.status === 'running' && fromLoad && !state.speedTimer) {
      document.querySelector('.speed-card')?.classList.add('is-testing');
      document.querySelector('.gauge-wrap')?.classList.add('is-testing');
      btn.disabled = true;
      btn.textContent = 'Testing...';
      startSpeedtestPolling();
    }
  }

  function startSpeedtestPolling() {
    clearInterval(state.speedTimer);
    state.speedTimer = setInterval(async () => {
      const res = await ksuExec(`sh ${CTL} speedtest --status`);
      try {
        applySpeedtestData(JSON.parse(res.stdout.trim()), false);
      } catch (_) {}
    }, 800);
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
      setTimeout(() => {
        const done = { status: 'done', phase: 'done', download_mbps: '64.80', upload_mbps: '28.40', ping_ms: 112, jitter_ms: 7, exit_ip: '104.28.14.9', colo: 'SIN', timestamp: Math.floor(Date.now() / 1000) };
        applySpeedtestData(done, false);
      }, 1400);
      return;
    }

    await ksuExec(`sh ${CTL} speedtest-bg`);
    startSpeedtestPolling();
  });

  $('set-autoboot').addEventListener('click', () => {
    state.settings.auto_boot = !state.settings.auto_boot;
    saveSettings(true);
  });

  $('set-hotspot').addEventListener('click', () => {
    state.settings.hotspot_proxy = !state.settings.hotspot_proxy;
    saveSettings(false);
  });

  $('set-healthcheck').addEventListener('click', () => {
    state.settings.health_check = state.settings.health_check === false;
    saveSettings(true);
  });

  const autoFoEl = $('set-autofailover');
  if (autoFoEl) {
    autoFoEl.addEventListener('click', () => {
      state.settings.auto_failover = state.settings.auto_failover === false;
      saveSettings(true);
    });
  }

  const btnHotspotRef = $('btn-hotspot-refresh');
  if (btnHotspotRef) {
    btnHotspotRef.addEventListener('click', async () => {
      btnHotspotRef.disabled = true;
      btnHotspotRef.textContent = 'Scanning...';
      if (!hasKsu) {
        setTimeout(() => {
          btnHotspotRef.disabled = false;
          btnHotspotRef.textContent = 'Refresh';
          renderHotspotClients([
            { ip: '192.168.43.45', mac: '02:11:22:33:44:55', hostname: 'Pixel-8-Pro', iface: 'wlan1', status: 'connected' },
            { ip: '192.168.43.12', mac: '06:22:33:44:55:66', hostname: 'Galaxy-Tab', iface: 'wlan1', status: 'connected' }
          ]);
          showToast('Refreshed hotspot clients');
        }, 300);
        return;
      }
      const res = await ksuExec(`sh ${CTL} hotspot-clients`);
      btnHotspotRef.disabled = false;
      btnHotspotRef.textContent = 'Refresh';
      try {
        const parsed = JSON.parse((res.stdout || '').trim());
        if (Array.isArray(parsed)) {
          state.hotspotClients = parsed;
          renderHotspotClients(state.hotspotClients);
          showToast(`Found ${parsed.length} client device(s)`);
        } else {
          renderHotspotClients([]);
        }
      } catch (_) {
        showToast('Failed to parse hotspot clients');
      }
    });
  }

  document.querySelectorAll('.ipv6-btn').forEach((b) => {
    b.addEventListener('click', () => { state.settings.ipv6_mode = b.dataset.ipv6; saveSettings(false); });
  });

  document.querySelectorAll('.dns-btn').forEach((b) => {
    b.addEventListener('click', () => { state.settings.dns_mode = b.dataset.dns; saveSettings(false); });
  });

  $('btn-save-ping-url').addEventListener('click', () => {
    const val = ($('set-ping-url').value || '').trim();
    if (!val || !/^https?:\/\//i.test(val)) {
      showToast('Enter a valid http:// or https:// URL');
      return;
    }
    state.settings.ping_url = val;
    saveSettings(true);
  });

  $('btn-toggle-qs-tile').addEventListener('click', async () => {
    if (!hasKsu) {
      state.runtime.enabled = !state.runtime.enabled;
      renderDashboard();
      showToast(state.runtime.enabled ? 'Action Toggle: Enabled' : 'Action Toggle: Disabled');
      return;
    }
    await ksuExec(`sh /data/adb/modules/netmodsu/action.sh`);
    await loadAll();
    showToast(state.runtime.enabled ? 'NETMODsu Enabled' : 'NETMODsu Disabled');
  });

  const btnCopyQs = $('btn-copy-qs-cmd');
  if (btnCopyQs) {
    btnCopyQs.addEventListener('click', async () => {
      const cmdText = $('qs-cmd-text') ? $('qs-cmd-text').textContent.trim() : 'su -c sh /data/adb/modules/netmodsu/action.sh';
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(cmdText);
        } else {
          const ta = document.createElement('textarea');
          ta.value = cmdText;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        showToast('Root command copied to clipboard');
      } catch (_) {
        showToast('Failed to copy command');
      }
    });
  }

  $('btn-reset-usage').addEventListener('click', async () => {
    if (!window.confirm('Reset recorded data usage counters?')) return;
    if (hasKsu) {
      const res = await ksuExec(`sh ${CTL} stats`);
      try {
        const d = JSON.parse((res.stdout || '').trim());
        if (d && d.ok) {
          state.usageOffsetTcp = Number(d.tproxy_tcp_bytes || 0);
          state.usageOffsetUdp = Number(d.tproxy_udp_bytes || 0);
          renderStatsObj(d);
          showToast('Data usage counters reset');
          return;
        }
      } catch (_) {}
    }
    state.usageOffsetTcp = 0;
    state.usageOffsetUdp = 0;
    $('usage-dl').textContent = '0 B';
    $('usage-ul').textContent = '0 B';
    $('usage-tcp').textContent = '0 B';
    $('usage-udp').textContent = '0 B';
    showToast('Data usage reset');
  });

  function renderApps(filter) {
    const list = $('apps-list');
    list.innerHTML = '';
    const q = (filter || '').toLowerCase();
    const filtered = state.apps.filter((a) => {
      if (state.appsOnlySelected && !state.bypassUids.has(a.uid)) return false;
      return !q || a.pkg.toLowerCase().includes(q);
    });
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'm3-body-sm';
      empty.textContent = state.appsOnlySelected ? 'No bypassed apps match' : 'No matching apps';
      list.appendChild(empty);
      return;
    }
    filtered.forEach((app) => {
      const row = document.createElement('label');
      row.className = 'app-row';
      const checked = state.bypassUids.has(app.uid);
      row.innerHTML = `<span class="truncate">${escapeHtml(app.pkg)} <small style="opacity:0.65">(${app.uid})</small></span><input type="checkbox" ${checked ? 'checked' : ''}/>`;
      row.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) state.bypassUids.add(app.uid);
        else state.bypassUids.delete(app.uid);
        updateBypassSummary();
      });
      list.appendChild(row);
    });
  }

  $('btn-load-apps').addEventListener('click', async () => {
    const btn = $('btn-load-apps');
    btn.disabled = true;
    btn.textContent = 'Loading...';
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
    btn.disabled = false;
    btn.textContent = 'Load Apps';
    $('apps-tools').classList.remove('hidden');
    $('btn-save-apps').classList.remove('hidden');
    renderApps($('app-search').value);
  });

  $('app-search').addEventListener('input', (e) => renderApps(e.target.value));

  $('btn-apps-selected').addEventListener('click', () => {
    state.appsOnlySelected = !state.appsOnlySelected;
    $('btn-apps-selected').classList.toggle('active', state.appsOnlySelected);
    renderApps($('app-search').value);
  });

  $('btn-apps-clear').addEventListener('click', () => {
    state.bypassUids.clear();
    updateBypassSummary();
    renderApps($('app-search').value);
    showToast('Cleared selection (tap Apply to save)');
  });

  $('btn-save-apps').addEventListener('click', async () => {
    const content = Array.from(state.bypassUids).join('\n') + '\n';
    if (hasKsu) {
      await ksuExec(`sh ${CTL} save-bypass-b64 '${toBase64(content)}'`);
    }
    updateBypassSummary();
    showToast('Bypass rules applied');
  });

  // In-App Profile Editor
  function getProxyOutbound(profile) {
    if (!profile || !profile.config || !Array.isArray(profile.config.outbounds)) return null;
    return profile.config.outbounds.find((o) => o && (o.tag === 'proxy' || o.protocol === 'vless')) || null;
  }

  function openProfileEditor(profile) {
    const ob = getProxyOutbound(profile);
    if (!ob) {
      showToast('Profile config cannot be edited');
      return;
    }
    state.editingProfileId = profile.id;
    const ss = ob.streamSettings || {};
    const tls = ss.tlsSettings || ss.realitySettings || {};
    const ws = ss.wsSettings || {};
    const hu = ss.httpupgradeSettings || {};
    const xh = ss.xhttpSettings || {};
    const gr = ss.grpcSettings || {};

    $('edit-name').value = profile.name || '';
    $('edit-host').value = (ob.settings && ob.settings.address) || profile.host || '';
    $('edit-port').value = String((ob.settings && ob.settings.port) || profile.port || 443);
    $('edit-sni').value = tls.serverName || '';
    $('edit-host-hdr').value = (ws.headers && ws.headers.Host) || hu.host || xh.host || '';
    $('edit-path').value = ws.path || hu.path || xh.path || gr.serviceName || '';
    $('edit-fp').value = tls.fingerprint || '';
    $('edit-vcn').value = (ss.tlsSettings && ss.tlsSettings.verifyPeerCertByName) || '';
    $('edit-insecure').checked = !!(ss.tlsSettings && ss.tlsSettings.allowInsecure);
    $('profile-editor-modal').classList.remove('hidden');
  }

  function closeProfileEditor() {
    state.editingProfileId = null;
    $('profile-editor-modal').classList.add('hidden');
  }

  $('btn-editor-close').addEventListener('click', closeProfileEditor);
  $('btn-editor-cancel').addEventListener('click', closeProfileEditor);
  $('profile-editor-modal').addEventListener('click', (e) => {
    if (e.target === $('profile-editor-modal')) closeProfileEditor();
  });

  $('btn-editor-save').addEventListener('click', async () => {
    const profile = state.profiles.find((p) => p.id === state.editingProfileId);
    if (!profile) return closeProfileEditor();
    const ob = getProxyOutbound(profile);
    if (!ob) return closeProfileEditor();

    const nextName = $('edit-name').value.trim();
    const nextHost = $('edit-host').value.trim();
    const nextPort = parseInt($('edit-port').value, 10);
    if (!nextHost || !Number.isFinite(nextPort) || nextPort < 1 || nextPort > 65535) {
      showToast('Enter a valid host and port (1-65535)');
      return;
    }
    const nextSni = $('edit-sni').value.trim();
    const nextHostHdr = $('edit-host-hdr').value.trim();
    const nextPath = $('edit-path').value.trim();
    const nextFp = $('edit-fp').value.trim();
    const nextVcn = $('edit-vcn').value.trim();
    const nextInsecure = $('edit-insecure').checked;

    if (nextName) profile.name = nextName;
    profile.host = nextHost;
    profile.port = nextPort;
    ob.settings = ob.settings || {};
    ob.settings.address = nextHost;
    ob.settings.port = nextPort;

    const ss = ob.streamSettings || (ob.streamSettings = {});
    const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(nextHost) || nextHost.includes(':');
    if (ss.security === 'tls') {
      const ts = ss.tlsSettings || (ss.tlsSettings = {});
      ts.serverName = nextSni || nextHostHdr || nextHost;
      if (nextFp) ts.fingerprint = nextFp;
      ts.allowInsecure = nextInsecure;
      if (nextVcn) {
        ts.verifyPeerCertByName = nextVcn;
      } else if (!isIp && !ts.pinnedPeerCertSha256 && !nextInsecure && ts.serverName.toLowerCase() !== nextHost.toLowerCase()) {
        ts.verifyPeerCertByName = ts.serverName + ',' + nextHost;
      } else {
        delete ts.verifyPeerCertByName;
      }
    } else if (ss.security === 'reality') {
      const rs = ss.realitySettings || (ss.realitySettings = {});
      rs.serverName = nextSni || nextHost;
      if (nextFp) rs.fingerprint = nextFp;
    }

    const net = (ss.network || profile.network || 'tcp').toLowerCase();
    if (net === 'ws') {
      ss.wsSettings = ss.wsSettings || {};
      if (nextPath) ss.wsSettings.path = nextPath;
      ss.wsSettings.headers = nextHostHdr ? { Host: nextHostHdr } : {};
    } else if (net === 'grpc') {
      ss.grpcSettings = ss.grpcSettings || {};
      if (nextPath) ss.grpcSettings.serviceName = nextPath;
    } else if (net === 'httpupgrade') {
      ss.httpupgradeSettings = ss.httpupgradeSettings || {};
      if (nextPath) ss.httpupgradeSettings.path = nextPath;
      ss.httpupgradeSettings.host = nextHostHdr || nextSni || nextHost;
    } else if (net === 'xhttp' || net === 'splithttp') {
      ss.xhttpSettings = ss.xhttpSettings || {};
      if (nextPath) ss.xhttpSettings.path = nextPath;
      ss.xhttpSettings.host = nextHostHdr || nextSni || nextHost;
    }

    // Update bootstrap DNS domain entry if server host changed
    if (profile.config.dns && Array.isArray(profile.config.dns.servers) && !isIp) {
      profile.config.dns.servers.forEach((srv) => {
        if (srv && typeof srv === 'object' && Array.isArray(srv.domains)) {
          srv.domains = ['full:' + nextHost];
        }
      });
    }

    // Keep URI in sync best-effort
    if (typeof profile.uri === 'string' && profile.uri.startsWith('vless://')) {
      try {
        const hashIdx = profile.uri.indexOf('#');
        const main = hashIdx !== -1 ? profile.uri.slice(8, hashIdx) : profile.uri.slice(8);
        const qIdx = main.indexOf('?');
        const authHost = qIdx !== -1 ? main.slice(0, qIdx) : main;
        const atIdx = authHost.indexOf('@');
        if (atIdx !== -1) {
          const userInfo = authHost.slice(0, atIdx);
          const params = new URLSearchParams(qIdx !== -1 ? main.slice(qIdx + 1) : '');
          if (nextSni) params.set('sni', nextSni); else params.delete('sni');
          if (nextHostHdr) params.set('host', nextHostHdr); else params.delete('host');
          if (net === 'grpc') { if (nextPath) params.set('serviceName', nextPath); }
          else if (nextPath) params.set('path', nextPath);
          if (nextFp) params.set('fp', nextFp);
          if (nextVcn) params.set('vcn', nextVcn); else params.delete('vcn');
          if (nextInsecure) params.set('allowInsecure', '1'); else params.delete('allowInsecure');
          const hostPart = nextHost.includes(':') ? '[' + nextHost + ']' : nextHost;
          profile.uri = 'vless://' + userInfo + '@' + hostPart + ':' + nextPort + '?' + params.toString() + '#' + encodeURIComponent(profile.name);
        }
      } catch (_) {}
    }

    closeProfileEditor();
    if (state.activeProfileId === profile.id) {
      await activateProfile(profile);
    } else {
      await persistProfiles();
      if (hasKsu) {
        const cfgB64 = toBase64(JSON.stringify(profile.config));
        await ksuExec(`sh ${CTL} save-profile-cfg-b64 '${profile.id}' '${cfgB64}'`);
      }
      showToast('Profile updated');
    }
  });

  // Backup & Restore (.json)
  function setBackupStatus(msg) {
    const el = $('backup-status');
    el.classList.remove('hidden');
    el.textContent = msg;
  }

  function buildBackupPayload() {
    return {
      app: 'netmodsu',
      version: 1,
      exportedAt: new Date().toISOString(),
      activeId: state.activeProfileId,
      profiles: state.profiles,
      settings: state.settings,
      bypassUids: Array.from(state.bypassUids)
    };
  }

  async function applyBackupObject(data) {
    if (!data || typeof data !== 'object' || (!Array.isArray(data.profiles) && !data.settings)) {
      throw new Error('Invalid NETMODsu backup file');
    }
    if (data.settings && typeof data.settings === 'object') {
      state.settings = Object.assign(state.settings, data.settings);
    }
    if (Array.isArray(data.profiles)) {
      state.profiles = data.profiles;
      state.profiles.forEach((p) => { if (p && p.config) migrateVlessConfig(p.config); });
      state.activeProfileId = data.activeId && state.profiles.some((p) => p.id === data.activeId)
        ? data.activeId
        : (state.profiles[0] ? state.profiles[0].id : null);
    }
    if (Array.isArray(data.bypassUids)) {
      state.bypassUids = new Set(data.bypassUids.map((x) => String(x).trim()).filter(Boolean));
    }

    if (hasKsu) {
      await ksuExec(`sh ${CTL} save-settings-b64 '${toBase64(JSON.stringify(state.settings))}' skip-sync`);
      const bypContent = Array.from(state.bypassUids).join('\n') + '\n';
      await ksuExec(`sh ${CTL} save-bypass-b64 '${toBase64(bypContent)}'`);
      await persistProfiles();
      const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
      if (activeProf && activeProf.config) {
        await activateProfile(activeProf);
      } else {
        await loadAll();
      }
    } else {
      renderDashboard();
      renderSettings();
      renderProfiles();
    }
    setBackupStatus('Restored ' + state.profiles.length + ' profile(s), settings, and ' + state.bypassUids.size + ' bypass UID(s)');
    showToast('Backup restored');
  }

  $('btn-export-backup').addEventListener('click', async () => {
    const targetDir = $('backup-folder').value.trim() || '/sdcard/Download';
    const jsonStr = JSON.stringify(buildBackupPayload(), null, 2);
    if (!hasKsu) {
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'netmodsu-backup-preview.json';
      a.click();
      URL.revokeObjectURL(url);
      setBackupStatus('Downloaded netmodsu-backup-preview.json');
      showToast('Backup exported');
      return;
    }
    const res = await ksuExec(`sh ${CTL} export-backup-b64 '${toBase64(targetDir)}' '${toBase64(jsonStr)}'`);
    try {
      const d = JSON.parse((res.stdout || '').trim());
      if (d.ok) {
        setBackupStatus('Saved: ' + d.file + ' (' + formatBytes(d.bytes || 0) + ')');
        showToast('Backup exported');
      } else {
        setBackupStatus('Failed: ' + (d.error || 'Write error'));
        showToast(d.error || 'Backup failed');
      }
    } catch (_) {
      setBackupStatus('Failed: ' + (res.stdout || res.stderr || 'Script error'));
    }
  });

  $('btn-backup-list').addEventListener('click', async () => {
    const targetDir = ($('backup-folder').value.trim() || '/sdcard/Download').replace(/\/+$/, '');
    const list = $('backup-files-list');
    list.classList.remove('hidden');
    list.innerHTML = '';
    let files = [];
    if (!hasKsu) {
      setBackupStatus('Use "Import File" to select a backup JSON in preview mode');
      list.innerHTML = '<div class="m3-body-sm">No device storage in preview mode</div>';
      return;
    }
    const res = await ksuExec(`sh ${CTL} list-backups-b64 '${toBase64(targetDir)}'`);
    files = (res.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (files.length === 0) {
      list.innerHTML = '<div class="m3-body-sm">No .json backups found in ' + escapeHtml(targetDir) + '</div>';
      return;
    }
    files.forEach((name) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-row';
      btn.innerHTML = `<span class="truncate">${escapeHtml(name)}</span><span style="opacity:0.75">Restore</span>`;
      btn.addEventListener('click', async () => {
        const fullPath = targetDir + '/' + name;
        const r = await ksuExec(`sh ${CTL} read-backup-b64 '${toBase64(fullPath)}'`);
        try {
          await applyBackupObject(JSON.parse((r.stdout || '').trim()));
        } catch (e) {
          setBackupStatus('Restore failed: ' + (e.message || 'Invalid JSON'));
          showToast('Restore failed');
        }
      });
      list.appendChild(btn);
    });
  });

  $('btn-import-backup-file').addEventListener('click', () => {
    $('backup-file-input').click();
  });

  $('backup-file-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await applyBackupObject(JSON.parse(String(reader.result || '')));
      } catch (err) {
        setBackupStatus('Restore failed: ' + (err.message || 'Invalid JSON'));
        showToast('Restore failed');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  });

  // Smart Logs Viewer
  function renderLogs() {
    const pre = $('logs-pre');
    const q = ($('logs-search').value || '').trim().toLowerCase();
    const sev = state.logSeverity;
    const lines = (state.rawLogs || '').split('\n');
    const filtered = lines.filter((line) => {
      if (q && !line.toLowerCase().includes(q)) return false;
      if (sev === 'error') return /\[error\]|error:|fatal|failed|timeout|panic/i.test(line);
      if (sev === 'warn') return /\[warning\]|\[warn\]|warn:|\[error\]|error:|fatal|failed|timeout|panic/i.test(line);
      return true;
    });
    pre.textContent = filtered.length > 0 ? filtered.join('\n') : '(no matching log lines)';
    pre.scrollTop = pre.scrollHeight;
  }

  async function loadLogs() {
    if (!hasKsu) {
      state.rawLogs = [
        '[2026-12-29 21:05:01] Boot completed. Starting NETMODsu service (auto_boot=true)',
        '[2026-12-29 21:05:03] Xray started (PID 6489, dns=10.1.1.1)',
        '[2026-12-29 21:05:04] TPROXY applied (mode=mobile_only iface=rmnet_data0)',
        '[2026-12-29 21:06:34] WARN: high latency detected (910 ms)',
        '[2026-12-29 21:07:10] ERROR: sample probe timeout on standby node'
      ].join('\n');
      renderLogs();
      return;
    }
    const res = await ksuExec(`sh ${CTL} logs ${state.logSource}`);
    state.rawLogs = res.stdout || '(empty)';
    renderLogs();
  }

  document.querySelectorAll('.log-src-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.log-src-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.logSource = btn.dataset.logsrc;
      loadLogs();
    });
  });

  document.querySelectorAll('.log-sev-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.log-sev-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.logSeverity = btn.dataset.sev;
      renderLogs();
    });
  });

  $('logs-search').addEventListener('input', renderLogs);

  $('btn-logs-live').addEventListener('click', () => {
    state.logsLive = !state.logsLive;
    const btn = $('btn-logs-live');
    btn.classList.toggle('active', state.logsLive);
    btn.setAttribute('aria-pressed', state.logsLive ? 'true' : 'false');
    clearInterval(state.logsTimer);
    state.logsTimer = null;
    if (state.logsLive) {
      loadLogs();
      state.logsTimer = setInterval(() => {
        if (document.visibilityState === 'visible') loadLogs();
      }, 3000);
    }
  });

  $('btn-copy-logs').addEventListener('click', () => {
    const txt = $('logs-pre').textContent || '';
    if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
    showToast('Logs copied');
  });

  $('btn-refresh-logs').addEventListener('click', loadLogs);

  $('btn-clear-logs').addEventListener('click', async () => {
    if (hasKsu) await ksuExec(`sh ${CTL} clear-logs ${state.logSource}`);
    state.rawLogs = '(cleared)';
    renderLogs();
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
    const dbgMode = $('debug-include-trace') && $('debug-include-trace').checked ? 'full' : 'fast';
    const btn = $('btn-export-debug');
    const statusEl = $('debug-export-status');
    btn.disabled = true;
    btn.textContent = 'Collecting...';
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Running diagnostics and saving report...';

    if (!hasKsu) {
      const sample = 'NETMODsu Debug Report (Preview)\nTarget folder: ' + targetDir + '\nMode: ' + dbgMode + '\nRouting: ' + state.settings.mode + '\n';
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

    const res = await ksuExec(`sh ${CTL} collect-debug-b64 '${toBase64(targetDir)}' '${dbgMode}'`);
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

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && hasKsu) {
      loadAll();
    }
  });

  loadAll();
})();
