export interface ParsedVlessProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  uuid: string;
  network: string;
  security: string;
  sni: string;
  flow: string;
  uri: string;
  config: Record<string, unknown>;
}

export interface ModuleSettings {
  mode: 'mobile_only' | 'always';
  auto_boot: boolean;
  ipv6_mode: 'block' | 'proxy' | 'direct';
  dns_mode: 'proxy' | 'direct';
  ping_url: string;
  hotspot_proxy: boolean;
  health_check: boolean;
  auto_failover?: boolean;
  theme: 'auto' | 'light' | 'dark';
}

export const DEFAULT_SETTINGS: ModuleSettings = {
  mode: 'mobile_only',
  auto_boot: true,
  ipv6_mode: 'block',
  dns_mode: 'proxy',
  ping_url: 'https://cp.cloudflare.com/generate_204',
  hotspot_proxy: false,
  health_check: true,
  auto_failover: true,
  theme: 'auto',
};

export function parseVlessUri(uri: string): ParsedVlessProfile {
  const raw = (uri || '').trim();
  if (!raw.startsWith('vless://')) {
    throw new Error('VLESS link must start with vless://');
  }

  const hashIdx = raw.indexOf('#');
  const name = hashIdx !== -1 ? decodeURIComponent(raw.slice(hashIdx + 1)).trim() : '';
  const main = hashIdx !== -1 ? raw.slice(8, hashIdx) : raw.slice(8);
  const qIdx = main.indexOf('?');
  const authHost = qIdx !== -1 ? main.slice(0, qIdx) : main;
  const queryStr = qIdx !== -1 ? main.slice(qIdx + 1) : '';

  const atIdx = authHost.indexOf('@');
  if (atIdx === -1) {
    throw new Error('Missing UUID@host in VLESS link');
  }

  const uuid = decodeURIComponent(authHost.slice(0, atIdx)).trim();
  if (!uuid) {
    throw new Error('Missing UUID in VLESS link');
  }

  const hostPort = authHost.slice(atIdx + 1).trim();
  let host = '';
  let port = 443;

  if (hostPort.startsWith('[')) {
    const endBracket = hostPort.indexOf(']');
    if (endBracket === -1) throw new Error('Invalid IPv6 host in VLESS link');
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

  if (!host) {
    throw new Error('Missing server host in VLESS link');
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

  const outboundSettings: Record<string, unknown> = {
    address: host,
    port,
    id: uuid,
    encryption,
  };
  if (flow) outboundSettings.flow = flow;

  const XRAY_MARK = 33554432; // 0x02000000 (Android reserved fwmark bit 25; preserves netId bits 0-15)
  const isIpLiteral = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':');

  const streamSettings: Record<string, unknown> = {
    network: network === 'http' ? 'xhttp' : network,
    security,
    sockopt: { mark: XRAY_MARK },
  };

  if (security === 'tls') {
    const effectiveSni = sni || hostHdr || host;
    const tlsSettings: Record<string, unknown> = {
      serverName: effectiveSni,
      allowInsecure,
      fingerprint: fp,
    };
    if (vcn) {
      tlsSettings.verifyPeerCertByName = vcn;
    } else if (!isIpLiteral && !pcs && !allowInsecure && effectiveSni.toLowerCase() !== host.toLowerCase()) {
      tlsSettings.verifyPeerCertByName = `${effectiveSni},${host}`;
    }
    if (pcs) {
      tlsSettings.pinnedPeerCertSha256 = pcs;
    }
    if (alpnRaw) {
      tlsSettings.alpn = alpnRaw.split(',').map((s) => s.trim()).filter(Boolean);
    }
    streamSettings.tlsSettings = tlsSettings;
  } else if (security === 'reality') {
    streamSettings.realitySettings = {
      serverName: sni || host,
      fingerprint: fp,
      publicKey: pbk,
      shortId: sid,
      spiderX: spx,
    };
  }

  if (network === 'ws') {
    streamSettings.wsSettings = {
      path,
      headers: hostHdr ? { Host: hostHdr } : {},
    };
  } else if (network === 'grpc') {
    streamSettings.grpcSettings = {
      serviceName,
      multiMode: mode === 'multi',
    };
  } else if (network === 'httpupgrade') {
    streamSettings.httpupgradeSettings = {
      path,
      host: hostHdr || sni || host,
    };
  } else if (network === 'xhttp' || network === 'splithttp' || network === 'http') {
    streamSettings.xhttpSettings = {
      path,
      host: hostHdr || sni || host,
    };
  }

  const dnsServers = isIpLiteral
    ? ['https://1.1.1.1/dns-query', '8.8.8.8']
    : [
        { address: '1.1.1.1', port: 53, domains: [`full:${host}`], skipFallback: true },
        { address: '8.8.8.8', port: 53, domains: [`full:${host}`], skipFallback: true, finalQuery: true },
        'https://1.1.1.1/dns-query',
        '8.8.8.8',
      ];

  const config = {
    log: {
      access: 'none',
      error: '/data/adb/netmodsu/xray.log',
      loglevel: 'warning',
    },
    policy: {
      levels: {
        '0': { handshake: 8, connIdle: 120, uplinkOnly: 2, downlinkOnly: 5 },
      },
    },
    dns: {
      tag: 'dns-in',
      queryStrategy: 'UseIPv4',
      servers: dnsServers,
    },
    inbounds: [
      {
        tag: 'socks-in',
        port: 10808,
        listen: '127.0.0.1',
        protocol: 'socks',
        settings: { auth: 'noauth', udp: true },
      },
      {
        tag: 'tproxy-in',
        port: 12345,
        listen: '0.0.0.0',
        protocol: 'dokodemo-door',
        settings: { network: 'tcp,udp', followRedirect: true },
        sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] },
        streamSettings: { sockopt: { tproxy: 'tproxy' } },
      },
    ],
    outbounds: [
      {
        tag: 'proxy',
        protocol: 'vless',
        settings: outboundSettings,
        streamSettings,
      },
      {
        tag: 'direct',
        protocol: 'freedom',
        streamSettings: { sockopt: { mark: XRAY_MARK } },
      },
      {
        tag: 'dns-out',
        protocol: 'dns',
        streamSettings: { sockopt: { mark: XRAY_MARK } },
      },
    ],
    routing: {
      domainStrategy: 'AsIs',
      rules: [
        { type: 'field', inboundTag: ['dns-in'], network: 'udp', port: 53, outboundTag: 'direct' },
        { type: 'field', inboundTag: ['dns-in'], network: 'tcp', port: 443, outboundTag: 'proxy' },
        { type: 'field', inboundTag: ['tproxy-in'], port: 53, outboundTag: 'dns-out' },
        { type: 'field', ip: ['geoip:private'], outboundTag: 'direct' },
        { type: 'field', outboundTag: 'proxy', network: 'tcp,udp' },
      ],
    },
  };

  return {
    id: 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: name || `${host}:${port}`,
    host,
    port,
    uuid,
    network,
    security,
    sni: sni || hostHdr || host,
    flow,
    uri: raw,
    config,
  };
}

export function migrateVlessConfig(config: Record<string, unknown>): boolean {
  const XRAY_MARK = 33554432;
  const outbounds = config?.outbounds;
  if (!Array.isArray(outbounds)) return false;
  let changed = false;
  let serverHost = '';

  for (const ob of outbounds) {
    if (!ob || typeof ob !== 'object') continue;
    if (
      ob.protocol === 'vless' &&
      ob.settings &&
      typeof ob.settings === 'object' &&
      Array.isArray(ob.settings.vnext) &&
      ob.settings.vnext[0]
    ) {
      const v = ob.settings.vnext[0];
      const u = Array.isArray(v.users) && v.users[0] ? v.users[0] : {};
      const flat: Record<string, unknown> = {
        address: v.address,
        port: v.port,
        id: u.id || '',
        encryption: u.encryption || 'none',
      };
      if (u.flow) flat.flow = u.flow;
      ob.settings = flat;
      changed = true;
    }
    if (ob.protocol === 'vless' && ob.settings && typeof (ob.settings as Record<string, unknown>).address === 'string') {
      serverHost = (ob.settings as Record<string, unknown>).address as string;
    }
    if (ob.tag === 'proxy' || ob.tag === 'direct' || ob.tag === 'dns-out') {
      const stream = (ob.streamSettings && typeof ob.streamSettings === 'object'
        ? ob.streamSettings
        : {}) as Record<string, unknown>;
      const sockopt = (stream.sockopt && typeof stream.sockopt === 'object'
        ? stream.sockopt
        : {}) as Record<string, unknown>;
      if (sockopt.mark === 255 || sockopt.mark == null) {
        sockopt.mark = XRAY_MARK;
        stream.sockopt = sockopt;
        ob.streamSettings = stream;
        changed = true;
      }
    }
    if (
      ob.protocol === 'vless' &&
      ob.streamSettings &&
      typeof ob.streamSettings === 'object' &&
      (ob.streamSettings as Record<string, unknown>).security === 'tls' &&
      (ob.streamSettings as Record<string, unknown>).tlsSettings &&
      typeof (ob.streamSettings as Record<string, unknown>).tlsSettings === 'object'
    ) {
      const ts = (ob.streamSettings as Record<string, unknown>).tlsSettings as Record<string, unknown>;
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
        ts.verifyPeerCertByName = `${ts.serverName},${serverHost}`;
        changed = true;
      }
    }
  }

  const isIpLiteral = !serverHost || /^(\d{1,3}\.){3}\d{1,3}$/.test(serverHost) || serverHost.includes(':');
  const dns = config.dns as Record<string, unknown> | undefined;
  const dnsHasLegacyLocal =
    dns &&
    Array.isArray(dns.servers) &&
    dns.servers.some((s) => typeof s === 'string' && s.startsWith('https+local://'));

  if (!dns || !dns.tag || dnsHasLegacyLocal) {
    config.dns = {
      tag: 'dns-in',
      queryStrategy: 'UseIPv4',
      servers: isIpLiteral
        ? ['https://1.1.1.1/dns-query', '8.8.8.8']
        : [
            { address: '1.1.1.1', port: 53, domains: [`full:${serverHost}`], skipFallback: true },
            { address: '8.8.8.8', port: 53, domains: [`full:${serverHost}`], skipFallback: true, finalQuery: true },
            'https://1.1.1.1/dns-query',
            '8.8.8.8',
          ],
    };
    changed = true;
  } else if (!isIpLiteral && dns && Array.isArray(dns.servers)) {
    const targetDomain = `full:${serverHost}`;
    let lastBootstrapIdx = -1;
    for (let i = 0; i < dns.servers.length; i++) {
      const s = dns.servers[i] as Record<string, unknown> | null;
      if (s && typeof s === 'object' && Array.isArray(s.domains) && s.domains.includes(targetDomain)) {
        if (s.skipFallback !== true) {
          s.skipFallback = true;
          changed = true;
        }
        lastBootstrapIdx = i;
      }
    }
    if (lastBootstrapIdx !== -1) {
      const last = dns.servers[lastBootstrapIdx] as Record<string, unknown>;
      if (last.finalQuery !== true) {
        last.finalQuery = true;
        changed = true;
      }
    }
  }

  const routing = config.routing as Record<string, unknown> | undefined;
  if (routing) {
    if (routing.domainStrategy === 'IPIfNonMatch') {
      routing.domainStrategy = 'AsIs';
      changed = true;
    }
    if (Array.isArray(routing.rules)) {
      const hasDnsInRule = routing.rules.some(
        (r) =>
          r &&
          typeof r === 'object' &&
          Array.isArray((r as Record<string, unknown>).inboundTag) &&
          ((r as Record<string, unknown>).inboundTag as unknown[]).includes('dns-in')
      );
      if (!hasDnsInRule) {
        routing.rules.unshift(
          { type: 'field', inboundTag: ['dns-in'], network: 'udp', port: 53, outboundTag: 'direct' },
          { type: 'field', inboundTag: ['dns-in'], network: 'tcp', port: 443, outboundTag: 'proxy' }
        );
        changed = true;
      }
    }
  }

  const blockUsed =
    routing &&
    Array.isArray(routing.rules) &&
    routing.rules.some(
      (r) => r && typeof r === 'object' && (r as Record<string, unknown>).outboundTag === 'block'
    );
  if (!blockUsed) {
    const filtered = outbounds.filter(
      (ob) => !(ob && typeof ob === 'object' && ob.protocol === 'blackhole' && ob.tag === 'block')
    );
    if (filtered.length !== outbounds.length) {
      config.outbounds = filtered;
      changed = true;
    }
  }

  if (!config.policy) {
    config.policy = {
      levels: {
        '0': { handshake: 8, connIdle: 120, uplinkOnly: 2, downlinkOnly: 5 },
      },
    };
    changed = true;
  }

  return changed;
}
