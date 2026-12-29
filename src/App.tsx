import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  FileCode2,
  Moon,
  Sun,
} from 'lucide-react';
import { MobileWebUiPreview } from './components/MobileWebUiPreview';
import { DEFAULT_SETTINGS, parseVlessUri, type ModuleSettings } from './lib/vless';

interface ModuleFileMeta {
  path: string;
  size: number;
  executable: boolean;
}

interface ModuleInfo {
  id: string;
  name: string;
  version: string;
  nextVersion: string;
  arch: string;
  xrayVersion: string;
  curlVersion: string;
  totalRawBytes: number;
  files: ModuleFileMeta[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function App() {
  const [darkMode, setDarkMode] = useState(false);
  const [settings, setSettings] = useState<ModuleSettings>(DEFAULT_SETTINGS);
  const [vlessUri, setVlessUri] = useState('');
  const [moduleInfo, setModuleInfo] = useState<ModuleInfo | null>(null);
  const [selectedFile, setSelectedFile] = useState('service.sh');
  const [fileContent, setFileContent] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadSuccess, setDownloadSuccess] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    fetch('/api/module-info')
      .then((r) => r.json())
      .then((data: ModuleInfo) => setModuleInfo(data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedFile || selectedFile.startsWith('bin/')) return;
    setLoadingFile(true);
    fetch(`/api/module-file?path=${encodeURIComponent(selectedFile)}`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('Binary or unavailable'))))
      .then((txt) => setFileContent(txt))
      .catch(() => setFileContent('# Binary or unavailable for inline preview'))
      .finally(() => setLoadingFile(false));
  }, [selectedFile]);

  const parsedVless = useMemo(() => {
    if (!vlessUri.trim()) return { ok: true as const, profile: null, error: null };
    try {
      return { ok: true as const, profile: parseVlessUri(vlessUri), error: null };
    } catch (e) {
      return {
        ok: false as const,
        profile: null,
        error: e instanceof Error ? e.message : 'Invalid VLESS URI',
      };
    }
  }, [vlessUri]);

  const updateSettings = (patch: Partial<ModuleSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const handleDownloadZip = async () => {
    if (vlessUri.trim() && !parsedVless.ok) {
      setDownloadError(parsedVless.error || 'Please fix your VLESS link before packaging.');
      return;
    }

    setDownloading(true);
    setDownloadError(null);
    setDownloadSuccess(false);

    try {
      const res = await fetch('/api/build-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vlessUri: vlessUri.trim() || undefined,
          settings,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Failed to build ZIP' }));
        throw new Error(err.error || 'Failed to build ZIP');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const ver = moduleInfo?.version || 'v1.0.0';
      a.download = `NETMODsu-KSU-${ver}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setDownloadSuccess(true);
      setTimeout(() => setDownloadSuccess(false), 3500);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  const inspectableFiles = useMemo(
    () => (moduleInfo?.files || []).filter((f) => !f.path.startsWith('bin/')),
    [moduleInfo]
  );

  return (
    <div className="min-h-screen bg-[#F6F8FC] dark:bg-[#111318] text-[#191C20] dark:text-[#E2E2E9]">
      {/* Strict 3-Zone Top Bar */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#181C22]/80 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-3.5 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-[#191C20] dark:text-white whitespace-nowrap shrink-0"
          >
            NETMODsu
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a
              href="#configure"
              className="hover:text-[#0B57D0] dark:hover:text-[#A8C7FA] transition-colors whitespace-nowrap shrink-0"
            >
              Configure
            </a>
            <a
              href="#preview"
              className="hover:text-[#0B57D0] dark:hover:text-[#A8C7FA] transition-colors whitespace-nowrap shrink-0"
            >
              WebUI Preview
            </a>
            <a
              href="#inspector"
              className="hover:text-[#0B57D0] dark:hover:text-[#A8C7FA] transition-colors whitespace-nowrap shrink-0"
            >
              Inspect Scripts
            </a>
            <a
              href="#install"
              className="hover:text-[#0B57D0] dark:hover:text-[#A8C7FA] transition-colors whitespace-nowrap shrink-0"
            >
              Flash Guide
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={handleDownloadZip}
              disabled={downloading}
              className="inline-flex items-center gap-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] dark:bg-[#A8C7FA] dark:hover:bg-[#8AB4F8] text-white dark:text-[#062E6F] px-5 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <Download className="w-4 h-4" />
              {downloading ? 'Packaging ZIP...' : 'Download Flashable ZIP'}
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="max-w-7xl mx-auto px-6 py-8 space-y-10">
        {/* Hero / Workspace Intro */}
        <section className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-slate-200 dark:border-slate-800 pb-7">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              KernelSU ARM64 Module · Current {moduleInfo?.version || 'v1.0.3'} · Next release{' '}
              {moduleInfo?.nextVersion || 'v1.0.4'} · Xray-core {moduleInfo?.xrayVersion || 'v26.12.22'}
            </p>
            <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-balance">
              Flashable VLESS Auto-Boot Module &amp; Material 3 WebUI
            </h1>
            <p className="text-sm md:text-base text-slate-600 dark:text-slate-400">
              Starts Xray automatically at boot, watches kernel route events to proxy mobile data only,
              and embeds an offline Material 3 WebUI with NetMod-style ping and built-in speedtest.
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode(!darkMode)}
              className="inline-flex items-center gap-2 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#1F242C] px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              {darkMode ? 'Light Mode' : 'Dark Mode'}
            </button>
          </div>
        </section>

        {downloadError && (
          <div
            role="alert"
            className="rounded-2xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200"
          >
            {downloadError}
          </div>
        )}

        {downloadSuccess && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
          >
            <Check className="w-4 h-4" />
            NETMODsu-KSU-{moduleInfo?.version || 'v1.0.0'}.zip downloaded. Flash it inside KernelSU Manager → Modules → Install.
          </div>
        )}

        {/* Primary 2-Column Studio Workspace */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Pre-Flash Configuration + Download */}
          <div id="configure" className="lg:col-span-7 space-y-6">
            <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#181C22] p-6 space-y-5">
              <div>
                <h2 className="text-lg font-semibold">Optional Pre-Flash VLESS Config</h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                  Paste an unlocked <code className="text-xs font-mono">vless://</code> link to embed it
                  directly into the ZIP, or leave blank and import it inside KernelSU Manager’s WebUI after
                  flashing.
                </p>
              </div>

              <div className="space-y-2">
                <label htmlFor="studio-vless-uri" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  VLESS URI
                </label>
                <textarea
                  id="studio-vless-uri"
                  value={vlessUri}
                  onChange={(e) => setVlessUri(e.target.value)}
                  rows={3}
                  placeholder="vless://uuid@your-server.com:443?security=reality&pbk=...&sni=...&fp=chrome&type=tcp#MyNode"
                  className="w-full rounded-2xl border border-slate-300 dark:border-slate-700 bg-[#F6F8FC] dark:bg-[#101318] px-4 py-3 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[#0B57D0] dark:focus:ring-[#A8C7FA]"
                />
                {vlessUri.trim() && (
                  <p
                    className={`text-xs font-medium ${
                      parsedVless.ok
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {parsedVless.ok && parsedVless.profile
                      ? `Valid VLESS node: ${parsedVless.profile.name} (${parsedVless.profile.host}:${parsedVless.profile.port} · ${parsedVless.profile.network.toUpperCase()} · ${parsedVless.profile.security.toUpperCase()})`
                      : parsedVless.error}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Default Network Scope
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded-full bg-slate-100 dark:bg-[#1F242C] p-1">
                    <button
                      type="button"
                      onClick={() => updateSettings({ mode: 'mobile_only' })}
                      className={`py-2 px-3 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                        settings.mode === 'mobile_only'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Mobile Only
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSettings({ mode: 'always' })}
                      className={`py-2 px-3 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                        settings.mode === 'always'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      All Networks
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    IPv6 Leak Protection
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-full bg-slate-100 dark:bg-[#1F242C] p-1">
                    {(['block', 'proxy', 'direct'] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => updateSettings({ ipv6_mode: opt })}
                        className={`py-2 px-2 rounded-full text-xs font-semibold capitalize transition-colors whitespace-nowrap ${
                          settings.ipv6_mode === opt
                            ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 cursor-pointer">
                  <div>
                    <div className="text-sm font-medium">Auto-boot VPN</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Enable on every reboot
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.auto_boot}
                    onChange={(e) => updateSettings({ auto_boot: e.target.checked })}
                    className="h-4 w-4 accent-[#0B57D0]"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 cursor-pointer">
                  <div>
                    <div className="text-sm font-medium">Hotspot TPROXY</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Proxy tethered clients
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.hotspot_proxy}
                    onChange={(e) => updateSettings({ hotspot_proxy: e.target.checked })}
                    className="h-4 w-4 accent-[#0B57D0]"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 cursor-pointer sm:col-span-2">
                  <div>
                    <div className="text-sm font-medium">Auto-Heal Tunnel</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Check tunnel every 90s when idle and auto-reload Xray if stalled
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.health_check}
                    onChange={(e) => updateSettings({ health_check: e.target.checked })}
                    className="h-4 w-4 accent-[#0B57D0]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {moduleInfo
                    ? `${moduleInfo.files.length} files · ${formatBytes(moduleInfo.totalRawBytes)} uncompressed (includes ARM64 Xray + cURL)`
                    : 'Loading bundle manifest...'}
                </div>
                <button
                  type="button"
                  onClick={handleDownloadZip}
                  disabled={downloading}
                  className="inline-flex items-center gap-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] dark:bg-[#A8C7FA] dark:hover:bg-[#8AB4F8] text-white dark:text-[#062E6F] px-6 py-3 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  {downloading
                    ? 'Building Flashable ZIP...'
                    : `Download NETMODsu-KSU-${moduleInfo?.version || 'v1.0.0'}.zip`}
                </button>
              </div>
            </div>

            {/* Flash & Test Checklist */}
            <div
              id="install"
              className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#181C22] p-6 space-y-4"
            >
              <h2 className="text-lg font-semibold">Installation &amp; Testing Steps</h2>
              <ol className="space-y-2.5 text-sm text-slate-700 dark:text-slate-300 list-decimal list-inside">
                <li>
                  Download{' '}
                  <code className="font-mono text-xs">
                    NETMODsu-KSU-{moduleInfo?.version || 'v1.0.0'}.zip
                  </code>{' '}
                  using the button above.
                </li>
                <li>
                  Open <strong>KernelSU Manager</strong> → <strong>Modules</strong> →{' '}
                  <strong>Install</strong>, select the ZIP, and reboot your device.
                </li>
                <li>
                  Tap <strong>WebUI</strong> on the NETMODsu module card inside KernelSU Manager to
                  import your <code className="font-mono text-xs">vless://</code> link (if not embedded),
                  run Ping / Speedtest, or toggle Mobile Data Only mode.
                </li>
                <li>
                  Optional Quick Settings Tile: Bind{' '}
                  <code className="font-mono text-xs">
                    sh /data/adb/modules/netmodsu/scripts/toggle.sh
                  </code>{' '}
                  in MacroDroid or Tasker for a notification-shade tile.
                </li>
              </ol>
            </div>
          </div>

          {/* Right Column: Live Interactive Material 3 WebUI Preview */}
          <div id="preview" className="lg:col-span-5">
            <MobileWebUiPreview
              settings={settings}
              onUpdateSettings={updateSettings}
              vlessUri={vlessUri}
              onVlessUriChange={setVlessUri}
            />
          </div>
        </section>

        {/* Script & Archive Inspector */}
        <section
          id="inspector"
          className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#181C22] p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">Module Archive &amp; Script Inspector</h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Inspect every root script and WebUI file included inside the flashable ZIP before flashing.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {selectedFile}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#F6F8FC] dark:bg-[#101318] p-2 max-h-[380px] overflow-y-auto space-y-1">
              {inspectableFiles.map((f) => {
                const active = f.path === selectedFile;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedFile(f.path)}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left text-xs font-mono transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#D3E3FD] text-[#041E49] dark:bg-[#0842A0] dark:text-[#D3E3FD] font-semibold'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{f.path}</span>
                    </span>
                    <span className="text-[11px] opacity-75 tabular-nums shrink-0">
                      {formatBytes(f.size)}
                    </span>
                  </button>
                );
              })}

              {(moduleInfo?.files || [])
                .filter((f) => f.path.startsWith('bin/'))
                .map((f) => (
                  <div
                    key={f.path}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-mono text-slate-500 dark:text-slate-400"
                  >
                    <span className="truncate">{f.path}</span>
                    <span className="text-[11px] tabular-nums shrink-0">
                      {formatBytes(f.size)} · bin
                    </span>
                  </div>
                ))}
            </div>

            <div className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#101318] text-[#E2E2E9] p-4 max-h-[380px] overflow-auto">
              <pre className="font-mono text-xs leading-relaxed whitespace-pre">
                {loadingFile ? 'Loading file...' : fileContent}
              </pre>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
