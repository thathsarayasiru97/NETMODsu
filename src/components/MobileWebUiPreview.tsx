import { useState } from 'react';
import {
  Gauge,
  LayoutGrid,
  ListFilter,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { parseVlessUri, type ModuleSettings } from '../lib/vless';

interface DemoProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  network: string;
  security: string;
  pingMs: number | null;
}

interface MobileWebUiPreviewProps {
  settings: ModuleSettings;
  onUpdateSettings: (patch: Partial<ModuleSettings>) => void;
  vlessUri: string;
  onVlessUriChange: (uri: string) => void;
}

export function MobileWebUiPreview({
  settings,
  onUpdateSettings,
  vlessUri,
  onVlessUriChange,
}: MobileWebUiPreviewProps) {
  const [tab, setTab] = useState<'dashboard' | 'profiles' | 'speedtest' | 'settings'>('dashboard');
  const [enabled, setEnabled] = useState(true);
  const [simNetwork, setSimNetwork] = useState<'mobile' | 'wifi'>('mobile');
  const [pingResult, setPingResult] = useState<{ delay: number; tcp: number; ip: string } | null>({
    delay: 118,
    tcp: 38,
    ip: '104.28.14.9 · SIN',
  });
  const [pingLoading, setPingLoading] = useState(false);

  const [speedState, setSpeedState] = useState<{
    running: boolean;
    phase: string;
    gauge: number;
    dl: string;
    ul: string;
    ping: string;
    jitter: string;
    colo: string;
  }>({
    running: false,
    phase: 'Measures real throughput over your VLESS tunnel',
    gauge: 0,
    dl: '-- Mbps',
    ul: '-- Mbps',
    ping: '-- ms',
    jitter: '-- ms',
    colo: 'Server: Cloudflare Speed Edge',
  });

  const [profiles, setProfiles] = useState<DemoProfile[]>(() => {
    if (vlessUri.trim().startsWith('vless://')) {
      try {
        const p = parseVlessUri(vlessUri);
        return [
          {
            id: p.id,
            name: p.name,
            host: p.host,
            port: p.port,
            network: p.network,
            security: p.security,
            pingMs: 118,
          },
        ];
      } catch {
        // ignore invalid initial uri
      }
    }
    return [
      {
        id: 'demo_sg',
        name: 'Singapore Reality',
        host: 'sg-edge.example.net',
        port: 443,
        network: 'tcp',
        security: 'reality',
        pingMs: 118,
      },
      {
        id: 'demo_jp',
        name: 'Tokyo WS TLS',
        host: 'jp-node.example.net',
        port: 443,
        network: 'ws',
        security: 'tls',
        pingMs: 154,
      },
    ];
  });
  const [activeId, setActiveId] = useState<string>(profiles[0]?.id || '');
  const [draftUri, setDraftUri] = useState('');
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [debugDir, setDebugDir] = useState('/sdcard/Download');
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [debugExportMsg, setDebugExportMsg] = useState<string | null>(null);

  const isTunnelActive =
    enabled && (settings.mode === 'always' || (settings.mode === 'mobile_only' && simNetwork === 'mobile'));
  const isWifiBypassed = enabled && settings.mode === 'mobile_only' && simNetwork === 'wifi';

  const activeProfile = profiles.find((p) => p.id === activeId);

  const showNotice = (msg: string) => {
    setPreviewNotice(msg);
    setTimeout(() => setPreviewNotice(null), 2200);
  };

  const handleRunPing = () => {
    setPingLoading(true);
    setTimeout(() => {
      const delay = Math.floor(92 + Math.random() * 55);
      const tcp = Math.floor(28 + Math.random() * 20);
      setPingResult({ delay, tcp, ip: '104.28.14.9 · SIN' });
      setPingLoading(false);
    }, 450);
  };

  const handleImportProfile = () => {
    try {
      const parsed = parseVlessUri(draftUri);
      const item: DemoProfile = {
        id: parsed.id,
        name: parsed.name,
        host: parsed.host,
        port: parsed.port,
        network: parsed.network,
        security: parsed.security,
        pingMs: null,
      };
      setProfiles((prev) => [item, ...prev]);
      setActiveId(item.id);
      onVlessUriChange(draftUri.trim());
      setDraftUri('');
      showNotice(`Activated ${item.name}`);
    } catch (e) {
      showNotice(e instanceof Error ? e.message : 'Invalid VLESS URI');
    }
  };

  const handleRunSpeedtest = () => {
    if (speedState.running) return;
    setSpeedState((prev) => ({
      ...prev,
      running: true,
      phase: 'Probing latency & jitter...',
      gauge: 0,
    }));

    setTimeout(() => {
      setSpeedState((prev) => ({
        ...prev,
        phase: 'Testing download speed...',
        ping: '114 ms',
        jitter: '6 ms',
        gauge: 68.4,
        dl: '68.40 Mbps',
      }));
    }, 550);

    setTimeout(() => {
      setSpeedState((prev) => ({
        ...prev,
        phase: 'Testing upload speed...',
        gauge: 29.2,
        ul: '29.20 Mbps',
      }));
    }, 1150);

    setTimeout(() => {
      setSpeedState((prev) => ({
        ...prev,
        running: false,
        phase: 'Speedtest complete',
        gauge: 68.4,
        colo: 'Exit: 104.28.14.9 · SIN',
      }));
    }, 1650);
  };

  const gaugeOffset = 270 - Math.min(1, speedState.gauge / 150) * 270;

  return (
    <div className="flex flex-col gap-3">
      {/* Interactive Network Simulator Strip */}
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
          Simulate device network
        </span>
        <div className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 dark:bg-slate-800 p-1">
          <button
            type="button"
            onClick={() => setSimNetwork('mobile')}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              simNetwork === 'mobile'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            Mobile Data
          </button>
          <button
            type="button"
            onClick={() => setSimNetwork('wifi')}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              simNetwork === 'wifi'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Wifi className="w-3.5 h-3.5" />
            Wi-Fi
          </button>
        </div>
      </div>

      {/* Material 3 WebUI Container */}
      <div className="relative flex flex-col rounded-[28px] border border-slate-200 dark:border-slate-800 bg-[#F7F9FC] dark:bg-[#101318] text-[#181C22] dark:text-[#E2E2E9] overflow-hidden shadow-sm">
        {/* M3 Top Bar */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC] dark:bg-[#101318]">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#0B57D0] dark:text-[#A8C7FA]" />
            <span className="font-semibold text-base tracking-tight">NETMODsu</span>
          </div>
          <button
            type="button"
            onClick={() => showNotice('Status refreshed')}
            className="w-10 h-10 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
            aria-label="Refresh preview status"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        {/* Content Scroll Viewport */}
        <div className="p-4 space-y-3.5 h-[520px] overflow-y-auto">
          {tab === 'dashboard' && (
            <>
              {/* Hero Connection Card */}
              <div
                className={`rounded-[24px] p-5 transition-colors ${
                  isTunnelActive
                    ? 'bg-[#D3E3FD] text-[#041E49] dark:bg-[#0842A0] dark:text-[#D3E3FD]'
                    : isWifiBypassed
                      ? 'bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF]'
                      : 'bg-[#E9EEF6] text-[#181C22] dark:bg-[#1F242C] dark:text-[#E2E2E9]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold opacity-80 mb-0.5">Tunnel Status</p>
                    <h3 className="text-2xl font-bold tracking-tight">
                      {isTunnelActive ? 'Protected' : isWifiBypassed ? 'Wi-Fi Bypassed' : 'Paused'}
                    </h3>
                    <p className="text-xs opacity-85 mt-1">
                      {isTunnelActive
                        ? `VLESS TPROXY active on ${simNetwork === 'mobile' ? 'rmnet_data0' : 'wlan0'}`
                        : isWifiBypassed
                          ? 'Waiting for Mobile Data to auto-connect'
                          : 'Tunnel paused via live toggle'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label="Toggle VLESS tunnel"
                    onClick={() => {
                      setEnabled(!enabled);
                      showNotice(!enabled ? 'VLESS Routing Enabled' : 'VLESS Routing Paused');
                    }}
                    className={`relative inline-flex h-8 w-[52px] shrink-0 cursor-pointer items-center rounded-full border-2 p-1 transition-colors ${
                      enabled
                        ? 'bg-[#0B57D0] border-[#0B57D0] dark:bg-[#A8C7FA] dark:border-[#A8C7FA]'
                        : 'bg-[#E1E7F1] border-[#73777F] dark:bg-[#292F39] dark:border-[#8D9199]'
                    }`}
                  >
                    <span
                      className={`inline-block rounded-full transition-transform ${
                        enabled
                          ? 'h-5 w-5 translate-x-[20px] bg-white dark:bg-[#062E6F]'
                          : 'h-4 w-4 translate-x-0 bg-[#73777F] dark:bg-[#8D9199]'
                      }`}
                    />
                  </button>
                </div>

                <div className="my-4 h-px bg-current opacity-15" />

                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="opacity-75">Network</div>
                    <div className="font-semibold truncate">
                      {simNetwork === 'mobile' ? 'Mobile · rmnet0' : 'Wi-Fi · wlan0'}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="opacity-75">Active Node</div>
                    <div className="font-semibold truncate">{activeProfile?.name || 'Custom'}</div>
                  </div>
                  <div className="min-w-0">
                    <div className="opacity-75">Real Delay</div>
                    <div className="font-semibold tabular-nums">
                      {pingResult ? `${pingResult.delay} ms` : '--'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Traffic Routing Mode */}
              <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-3">
                <div>
                  <div className="text-sm font-semibold">Traffic Routing Scope</div>
                  <div className="text-xs text-[#43474E] dark:text-[#C3C7CF]">
                    Auto-bypass Wi-Fi via kernel route events
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-full bg-[#E9EEF6] dark:bg-[#1F242C] p-1 border border-[#C3C7CF]/60 dark:border-[#43474E]/60">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ mode: 'mobile_only' })}
                    className={`min-h-[38px] rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                      settings.mode === 'mobile_only'
                        ? 'bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF]'
                        : 'text-[#43474E] dark:text-[#C3C7CF]'
                    }`}
                  >
                    Mobile Data Only
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ mode: 'always' })}
                    className={`min-h-[38px] rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                      settings.mode === 'always'
                        ? 'bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF]'
                        : 'text-[#43474E] dark:text-[#C3C7CF]'
                    }`}
                  >
                    All Networks
                  </button>
                </div>
              </div>

              {/* NetMod-Style Ping Card */}
              <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">Tunnel Latency Check</div>
                    <div className="text-xs text-[#43474E] dark:text-[#C3C7CF]">
                      HTTPS 204 probe through SOCKS5
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRunPing}
                    disabled={pingLoading}
                    className="min-h-[40px] px-4 rounded-full bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    {pingLoading ? 'Pinging...' : 'Ping Now'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-2.5">
                    <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Delay</div>
                    <div className="text-sm font-bold tabular-nums mt-0.5">
                      {pingResult ? `${pingResult.delay} ms` : '--'}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-2.5">
                    <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Handshake</div>
                    <div className="text-sm font-bold tabular-nums mt-0.5">
                      {pingResult ? `${pingResult.tcp} ms` : '--'}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-2.5">
                    <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Exit IP</div>
                    <div className="text-[11px] font-semibold tabular-nums mt-0.5 truncate">
                      {pingResult ? pingResult.ip : '--'}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'profiles' && (
            <>
              <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-2.5">
                <div className="text-sm font-semibold">Import VLESS URI</div>
                <textarea
                  value={draftUri}
                  onChange={(e) => setDraftUri(e.target.value)}
                  rows={2}
                  placeholder="vless://uuid@host:443?security=reality&type=tcp#Node"
                  className="w-full rounded-2xl border border-[#73777F] dark:border-[#43474E] bg-[#F7F9FC] dark:bg-[#101318] px-3 py-2 text-xs font-mono"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleImportProfile}
                    className="min-h-[40px] px-4 rounded-full bg-[#0B57D0] text-white dark:bg-[#A8C7FA] dark:text-[#062E6F] text-xs font-semibold whitespace-nowrap"
                  >
                    Import &amp; Activate
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfiles((prev) =>
                        prev.map((p) => ({ ...p, pingMs: Math.floor(88 + Math.random() * 90) }))
                      );
                      showNotice('Pinged all profiles');
                    }}
                    className="min-h-[40px] px-4 rounded-full border border-[#73777F] text-[#0B57D0] dark:text-[#A8C7FA] text-xs font-semibold whitespace-nowrap"
                  >
                    Ping All
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfiles((prev) =>
                        [...prev].sort((a, b) => (a.pingMs ?? 999999) - (b.pingMs ?? 999999))
                      );
                      showNotice('Sorted fastest profiles first');
                    }}
                    className="min-h-[40px] px-4 rounded-full bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] text-xs font-semibold whitespace-nowrap"
                  >
                    Best First
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {profiles.map((p) => {
                  const selected = p.id === activeId;
                  return (
                    <div
                      key={p.id}
                      className={`rounded-[20px] p-3.5 border space-y-2.5 ${
                        selected
                          ? 'bg-[#E9EEF6] dark:bg-[#1F242C] border-[#0B57D0] dark:border-[#A8C7FA]'
                          : 'bg-[#EFF3FA] dark:bg-[#181C22] border-[#C3C7CF]/60 dark:border-[#43474E]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">{p.name}</div>
                          <div className="text-xs text-[#43474E] dark:text-[#C3C7CF] truncate">
                            {p.host}:{p.port} · {p.network.toUpperCase()} · {p.security.toUpperCase()}
                          </div>
                        </div>
                        <span className="text-xs font-bold tabular-nums text-[#146C2E] dark:text-[#6DD58C] shrink-0">
                          {p.pingMs ? `${p.pingMs} ms` : '--'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveId(p.id);
                            showNotice(`Activated ${p.name}`);
                          }}
                          className={`min-h-[34px] px-3.5 rounded-full text-xs font-semibold ${
                            selected
                              ? 'bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF]'
                              : 'bg-[#0B57D0] text-white dark:bg-[#A8C7FA] dark:text-[#062E6F]'
                          }`}
                        >
                          {selected ? 'Active' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const ms = Math.floor(85 + Math.random() * 85);
                            setProfiles((prev) =>
                              prev.map((x) => (x.id === p.id ? { ...x, pingMs: ms } : x))
                            );
                          }}
                          className="min-h-[34px] px-3.5 rounded-full border border-[#73777F] text-[#0B57D0] dark:text-[#A8C7FA] text-xs font-semibold"
                        >
                          Ping
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {tab === 'speedtest' && (
            <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-4">
              <div>
                <div className="text-sm font-semibold">Built-in Tunnel Speedtest</div>
                <div className="text-xs text-[#43474E] dark:text-[#C3C7CF]">{speedState.phase}</div>
              </div>

              <div className="relative w-[200px] h-[118px] mx-auto">
                <svg className="w-full h-full" viewBox="0 0 220 130" aria-hidden="true">
                  <path
                    d="M 24 112 A 86 86 0 0 1 196 112"
                    fill="none"
                    className="stroke-[#E1E7F1] dark:stroke-[#292F39]"
                    strokeWidth="14"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 24 112 A 86 86 0 0 1 196 112"
                    fill="none"
                    className="stroke-[#0B57D0] dark:stroke-[#A8C7FA] transition-all duration-300"
                    strokeWidth="14"
                    strokeLinecap="round"
                    strokeDasharray="270"
                    strokeDashoffset={gaugeOffset}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-end pb-2">
                  <span className="text-3xl font-bold tabular-nums leading-none">
                    {speedState.gauge.toFixed(1)}
                  </span>
                  <span className="text-xs text-[#43474E] dark:text-[#C3C7CF] mt-1">Mbps</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-3">
                  <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Download</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">{speedState.dl}</div>
                </div>
                <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-3">
                  <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Upload</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">{speedState.ul}</div>
                </div>
                <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-3">
                  <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Ping</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">{speedState.ping}</div>
                </div>
                <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-3">
                  <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">Jitter</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">{speedState.jitter}</div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-xs text-[#43474E] dark:text-[#C3C7CF] truncate">
                  {speedState.colo}
                </span>
                <button
                  type="button"
                  onClick={handleRunSpeedtest}
                  disabled={speedState.running}
                  className="min-h-[40px] px-4 rounded-full bg-[#0B57D0] text-white dark:bg-[#A8C7FA] dark:text-[#062E6F] text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  {speedState.running ? 'Testing...' : 'Start Speedtest'}
                </button>
              </div>
            </div>
          )}

          {tab === 'settings' && (
            <>
              <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-3">
                <div className="text-sm font-semibold">Core Preferences</div>
                <div className="flex items-center justify-between gap-3 py-1">
                  <div>
                    <div className="text-xs font-semibold">Auto-Start at Boot</div>
                    <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">
                      Enable VLESS routing automatically on boot
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.auto_boot}
                    onClick={() => onUpdateSettings({ auto_boot: !settings.auto_boot })}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 p-0.5 transition-colors ${
                      settings.auto_boot
                        ? 'bg-[#0B57D0] border-[#0B57D0] dark:bg-[#A8C7FA] dark:border-[#A8C7FA]'
                        : 'bg-[#E1E7F1] border-[#73777F] dark:bg-[#292F39] dark:border-[#8D9199]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full transition-transform ${
                        settings.auto_boot
                          ? 'translate-x-5 bg-white dark:bg-[#062E6F]'
                          : 'translate-x-0 bg-[#73777F] dark:bg-[#8D9199]'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 py-1 border-t border-[#C3C7CF]/40 dark:border-[#43474E]/40 pt-3">
                  <div>
                    <div className="text-xs font-semibold">Proxy Hotspot Clients</div>
                    <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">
                      Route tethered devices through VLESS
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.hotspot_proxy}
                    onClick={() => onUpdateSettings({ hotspot_proxy: !settings.hotspot_proxy })}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 p-0.5 transition-colors ${
                      settings.hotspot_proxy
                        ? 'bg-[#0B57D0] border-[#0B57D0] dark:bg-[#A8C7FA] dark:border-[#A8C7FA]'
                        : 'bg-[#E1E7F1] border-[#73777F] dark:bg-[#292F39] dark:border-[#8D9199]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full transition-transform ${
                        settings.hotspot_proxy
                          ? 'translate-x-5 bg-white dark:bg-[#062E6F]'
                          : 'translate-x-0 bg-[#73777F] dark:bg-[#8D9199]'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 py-1 border-t border-[#C3C7CF]/40 dark:border-[#43474E]/40 pt-3">
                  <div>
                    <div className="text-xs font-semibold">Auto-Heal Tunnel</div>
                    <div className="text-[11px] text-[#43474E] dark:text-[#C3C7CF]">
                      Check every 90s when idle and reload Xray if stalled
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.health_check}
                    onClick={() => onUpdateSettings({ health_check: !settings.health_check })}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 p-0.5 transition-colors ${
                      settings.health_check
                        ? 'bg-[#0B57D0] border-[#0B57D0] dark:bg-[#A8C7FA] dark:border-[#A8C7FA]'
                        : 'bg-[#E1E7F1] border-[#73777F] dark:bg-[#292F39] dark:border-[#8D9199]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full transition-transform ${
                        settings.health_check
                          ? 'translate-x-5 bg-white dark:bg-[#062E6F]'
                          : 'translate-x-0 bg-[#73777F] dark:bg-[#8D9199]'
                      }`}
                    />
                  </button>
                </div>

                <div className="border-t border-[#C3C7CF]/40 dark:border-[#43474E]/40 pt-3 space-y-1.5">
                  <div className="text-xs font-semibold">Ping &amp; Health Probe URL</div>
                  <input
                    type="url"
                    value={settings.ping_url}
                    onChange={(e) => onUpdateSettings({ ping_url: e.target.value })}
                    aria-label="Ping probe URL"
                    className="w-full rounded-xl border border-[#73777F] dark:border-[#43474E] bg-[#F7F9FC] dark:bg-[#101318] px-3 py-2 font-mono text-[11px]"
                  />
                </div>
              </div>

              <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-2.5">
                <div className="text-sm font-semibold">Quick Settings Tile Command</div>
                <div className="text-xs text-[#43474E] dark:text-[#C3C7CF]">
                  Bind this root command in MacroDroid / Tasker for a notification-shade tile:
                </div>
                <div className="rounded-xl bg-[#E9EEF6] dark:bg-[#1F242C] p-2.5 font-mono text-[11px] break-all">
                  sh /data/adb/modules/netmodsu/scripts/toggle.sh
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard
                      ?.writeText('sh /data/adb/modules/netmodsu/scripts/toggle.sh')
                      .catch(() => {});
                    setCopiedCmd(true);
                    setTimeout(() => setCopiedCmd(false), 1800);
                  }}
                  className="min-h-[38px] px-4 rounded-full bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] text-xs font-semibold"
                >
                  {copiedCmd ? 'Copied' : 'Copy Root Command'}
                </button>
              </div>

              <div className="rounded-[22px] p-4 bg-[#EFF3FA] dark:bg-[#181C22] border border-[#C3C7CF]/60 dark:border-[#43474E]/60 space-y-2.5">
                <div className="text-sm font-semibold">Debug Report Export (.txt)</div>
                <div className="text-xs text-[#43474E] dark:text-[#C3C7CF]">
                  Collects routes, iptables, sanitized config, curl probes, and logs into a .txt file.
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={debugDir}
                    onChange={(e) => setDebugDir(e.target.value)}
                    aria-label="Destination folder"
                    className="flex-1 min-w-0 rounded-xl border border-[#73777F] dark:border-[#43474E] bg-[#F7F9FC] dark:bg-[#101318] px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowFolderPicker(!showFolderPicker)}
                    className="min-h-[38px] px-3.5 rounded-full border border-[#73777F] text-[#0B57D0] dark:text-[#A8C7FA] text-xs font-semibold whitespace-nowrap"
                  >
                    Browse
                  </button>
                </div>

                {showFolderPicker && (
                  <div className="rounded-2xl bg-[#E9EEF6] dark:bg-[#1F242C] p-3 space-y-2 border border-[#C3C7CF]/60 dark:border-[#43474E]/60">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {['/sdcard/Download', '/sdcard/Documents', '/sdcard/NETMODsu'].map((dir) => (
                        <button
                          key={dir}
                          type="button"
                          onClick={() => {
                            setDebugDir(dir);
                            setShowFolderPicker(false);
                            showNotice(`Selected ${dir}`);
                          }}
                          className="min-h-[32px] px-3 rounded-full bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] text-[11px] font-semibold"
                        >
                          {dir.replace('/sdcard/', '')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                    setDebugExportMsg(`Saved: ${debugDir}/netmodsu-debug-${ts}.txt (14.2 KB)`);
                    showNotice('Debug report saved');
                  }}
                  className="min-h-[40px] px-4 rounded-full bg-[#0B57D0] text-white dark:bg-[#A8C7FA] dark:text-[#062E6F] text-xs font-semibold"
                >
                  Save Debug Log (.txt)
                </button>
                {debugExportMsg && (
                  <div className="text-[11px] font-mono text-[#146C2E] dark:text-[#6DD58C] break-all">
                    {debugExportMsg}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Snackbar inside WebUI preview */}
        {previewNotice && (
          <div className="absolute bottom-20 left-1/2 -translate-x-1/2 rounded-xl bg-[#181C22] text-[#F7F9FC] dark:bg-[#E2E2E9] dark:text-[#101318] px-3.5 py-2 text-xs font-medium shadow-md whitespace-nowrap">
            {previewNotice}
          </div>
        )}

        {/* Material 3 Navigation Bar */}
        <nav
          aria-label="Preview WebUI navigation"
          className="grid grid-cols-4 border-t border-slate-200/80 dark:border-slate-800 bg-[#E9EEF6] dark:bg-[#1F242C] px-2 py-1.5"
        >
          {(
            [
              { id: 'dashboard', label: 'Status', icon: LayoutGrid },
              { id: 'profiles', label: 'Profiles', icon: ListFilter },
              { id: 'speedtest', label: 'Speedtest', icon: Gauge },
              { id: 'settings', label: 'Settings', icon: Settings },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[48px] cursor-pointer"
              >
                <span
                  className={`flex items-center justify-center w-14 h-7 rounded-full transition-colors ${
                    active
                      ? 'bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF]'
                      : 'text-[#43474E] dark:text-[#C3C7CF]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </span>
                <span
                  className={`text-[11px] font-semibold ${
                    active
                      ? 'text-[#181C22] dark:text-[#E2E2E9]'
                      : 'text-[#43474E] dark:text-[#C3C7CF]'
                  }`}
                >
                  {label}
                </span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
