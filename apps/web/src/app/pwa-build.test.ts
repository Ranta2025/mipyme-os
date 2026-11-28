// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webManifest } from './manifest';

/** `apps/web`, resolved from this test file. */
const WEB_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BUILD_TIMEOUT_MS = 120_000;

let outDir = '';
let indexHtml = '';
let manifestRaw = '';
let serviceWorker = '';

beforeAll(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'mipyme-os-web-build-'));
  await build({
    configFile: path.join(WEB_ROOT, 'vite.config.ts'),
    root: WEB_ROOT,
    logLevel: 'silent',
    build: { outDir, emptyOutDir: true, sourcemap: false },
  });

  indexHtml = await readFile(path.join(outDir, 'index.html'), 'utf8');
  manifestRaw = await readFile(path.join(outDir, 'manifest.webmanifest'), 'utf8');
  serviceWorker = await readFile(path.join(outDir, 'sw.js'), 'utf8');
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  if (outDir !== '') {
    await rm(outDir, { recursive: true, force: true });
  }
}, BUILD_TIMEOUT_MS);

describe('installable PWA build', () => {
  it('emits a Spanish web manifest with in-repo icons', () => {
    const manifest = JSON.parse(manifestRaw) as typeof webManifest;

    expect(manifest.name).toBe('MiPyME OS');
    expect(manifest.lang).toBe('es');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    expect(manifest.icons.some((icon) => icon.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((icon) => icon.sizes === '512x512')).toBe(true);
  });

  it('copies every declared icon into the build output', async () => {
    for (const icon of webManifest.icons) {
      const iconPath = path.join(outDir, icon.src.replace(/^\//, ''));
      const stats = await stat(iconPath);
      expect(stats.size).toBeGreaterThan(0);
    }
  });

  it('links the manifest and registers the service worker from index.html', () => {
    expect(indexHtml).toContain('rel="manifest"');
    expect(indexHtml).toContain('manifest.webmanifest');
    expect(indexHtml).toContain('registerSW.js');
  });

  it('precaches the shell so the app loads with no network', () => {
    expect(serviceWorker).toContain('precacheAndRoute');
    expect(serviceWorker).toContain('index.html');
    expect(serviceWorker).toMatch(/NavigateFallback|navigateFallback|index\.html/);
  });
});

describe('theme bootstrapping', () => {
  it('applies the stored theme before the app bundle runs, so there is no flash', async () => {
    const sourceHtml = await readFile(path.join(WEB_ROOT, 'index.html'), 'utf8');
    const themeScriptIndex = sourceHtml.indexOf('mipyme-os-theme');
    const bundleIndex = sourceHtml.indexOf('src/main.tsx');

    expect(themeScriptIndex).toBeGreaterThan(-1);
    expect(bundleIndex).toBeGreaterThan(-1);
    expect(themeScriptIndex).toBeLessThan(bundleIndex);
    expect(sourceHtml).toContain("classList.toggle('dark'");
  });
});
