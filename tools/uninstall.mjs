#! /usr/bin/env node
/** 回滚 dsh-vpn-exit：移除依赖、bundles 条目与 node_modules 链接。
 * 用法：node tools/uninstall.mjs [--profile desktop]
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const NAME = 'dsh-vpn-exit'
const argv = process.argv.slice(2)
const profileFlag = argv.indexOf('--profile')
const profileName = (profileFlag >= 0 ? argv[profileFlag + 1] : '') || process.env.DSH_PROFILE || 'desktop'
const PROFILE = path.join(os.homedir(), '.dsh', 'profiles', profileName)
const manifestPath = path.join(PROFILE, 'package.json')
const linkPath = path.join(PROFILE, 'node_modules', NAME)

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
if (manifest.dependencies) delete manifest.dependencies[NAME]
const bundles = manifest?.dsh?.profile?.bundles
if (Array.isArray(bundles)) manifest.dsh.profile.bundles = bundles.filter((x) => x !== NAME)
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

try {
  fs.lstatSync(linkPath)
  fs.unlinkSync(linkPath)
  console.log('link removed')
} catch (err) {
  console.log('link removed: ' + (err.code === 'ENOENT' ? 'absent' : String(err.message)))
}
console.log('rollback done')
