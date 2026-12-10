import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceHome } from '../lib/reference-store.mjs';

if (process.platform !== 'darwin')
  throw Error('On Linux use cron or a systemd timer to run the sync command.');
const label = 'ai.symmetriad.appfoundry.reference-sync';
const domain = 'gui/' + process.getuid(),
  service = domain + '/' + label;
const dir = join(homedir(), 'Library', 'LaunchAgents'),
  file = join(dir, label + '.plist');
const home = referenceHome(),
  script = fileURLToPath(new URL('landing-references.mjs', import.meta.url));
const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const mode = process.argv[2];
if (mode === 'status') {
  execFileSync('/bin/launchctl', ['print', service], { stdio: 'inherit' });
} else if (mode === 'install') {
  mkdirSync(dir, { recursive: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(script)}</string><string>sync</string><string>--pages</string><string>4</string></array>
<key>EnvironmentVariables</key><dict><key>APPFOUNDRY_REFERENCE_HOME</key><string>${xml(home)}</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>15</integer></dict>
<key>ProcessType</key><string>Background</string>
<key>StandardErrorPath</key><string>${xml(join(home, 'sync.log'))}</string>
</dict></plist>\n`;
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : null;
  let installed = false;
  try {
    execFileSync('/bin/launchctl', ['print', service], { stdio: 'ignore' });
    installed = true;
  } catch {}
  if (installed && previous === plist) {
    console.log(label + ' already registered.');
    process.exit(0);
  }
  writeFileSync(file, plist, { mode: 0o600 });
  execFileSync('/usr/bin/plutil', ['-lint', file], { stdio: 'inherit' });
  if (installed) execFileSync('/bin/launchctl', ['bootout', service]);
  execFileSync('/bin/launchctl', ['bootstrap', domain, file]);
  execFileSync('/bin/launchctl', ['print', service], { stdio: 'ignore' });
  console.log(label + ' scheduled daily at 03:15 local time. ' + file);
} else throw Error('Use install or status.');
