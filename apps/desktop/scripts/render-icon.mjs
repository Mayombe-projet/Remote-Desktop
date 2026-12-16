/**
 * Régénère build/icon.png (512 px) à partir de build/icon.svg, avec le moteur de rendu d'Electron.
 * Usage : npx electron scripts/render-icon.mjs
 * electron-builder en dérive ensuite l'icône Windows (.ico).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 512 px : la fenêtre hors écran ne peut pas dépasser la hauteur de l'écran ; suffisant pour le .ico.
const SIZE = 512;
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = readFileSync(join(__dirname, '..', 'build', 'icon.svg'), 'utf8');
  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true },
  });
  const html = `<html><body style="margin:0;background:transparent">${svg.replace(
    /width="\d+" height="\d+"/,
    `width="${SIZE}" height="${SIZE}"`,
  )}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 300));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
  writeFileSync(
    join(__dirname, '..', 'build', 'icon.png'),
    image.resize({ width: SIZE, height: SIZE }).toPNG(),
  );
  console.log('icon.png', image.getSize());
  app.quit();
});
