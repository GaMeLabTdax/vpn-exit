#! /usr/bin/env node
/**
 * 把 dsh-vpn-exit 安装进当前机器的 DSH profile：
 *   1) package.json 里加 link: 依赖 + dsh.profile.bundles 条目（带备份）；
 *   2) node_modules/dsh-vpn-exit 建 junction（失败则退回复制）；
 *   3) 校验 JSON、链接与包入口。
 *
 * 用法：
 *   node tools/install.mjs                 # 默认 desktop profile
 *   node tools/install.mjs --profile web   # 指定 profile
 *   DSH_PROFILE=web node tools/install.mjs
 *
 * 幂等：重复执行只保证状态正确。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..')
const NAME = 'dsh-vpn-exit'
const SPEC = 'link:' + SRC

const argv = process.argv.slice(2)
const profileFlag = argv.indexOf('--profile')
const profileName = (profileFlag >= 0 ? argv[profileFlag + 1] : '') || process.env.DSH_PROFILE || 'desktop'
const PROFILE = path.join(os.homedir(), '.dsh', 'profiles', profileName)

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const result = { profile: PROFILE, source: SRC, steps: [], warnings: [] }

if (!fs.existsSync(path.join(SRC, 'package.json'))) throw new Error('plugin source missing: ' + SRC)
if (!fs.existsSync(path.join(PROFILE, 'package.json'))) throw new Error('profile missing: ' + PROFILE)

const manifestPath = path.join(PROFILE, 'package.json')
const modulesDir = path.join(PROFILE, 'node_modules')
const linkPath = path.join(modulesDir, NAME)

const manifest = readJson(manifestPath)
manifest.dependencies = manifest.dependencies || {}
manifest.dsh = manifest.dsh || {}
manifest.dsh.profile = manifest.dsh.profile || {}
manifest.dsh.profile.bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : []

const backup = manifestPath + '.vpn-exit-backup-' + stamp()
fs.copyFileSync(manifestPath, backup)
result.steps.push('backup=' + path.basename(backup))

manifest.dependencies[NAME] = SPEC
if (!manifest.dsh.profile.bundles.includes(NAME)) manifest.dsh.profile.bundles.push(NAME)
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
result.steps.push('manifest=updated')

readJson(manifestPath)
result.steps.push('manifest=json-ok')

fs.mkdirSync(modulesDir, { recursive: true })

function sameTarget(p) {
  try {
    return fs.realpathSync(p) === fs.realpathSync(SRC)
  } catch (err) {
    return false
  }
}

if (sameTarget(linkPath)) {
  result.steps.push('link=already')
} else {
  const existing = fs.lstatSync(linkPath, { throwIfNoEntry: false })
  if (existing) {
    const moved = linkPath + '.old-' + stamp()
    fs.renameSync(linkPath, moved)
    result.warnings.push('existing node_modules/' + NAME + ' moved to ' + path.basename(moved))
  }
  try {
    fs.symlinkSync(SRC, linkPath, 'junction')
    result.steps.push('link=junction')
  } catch (err) {
    fs.cpSync(SRC, linkPath, { recursive: true })
    result.steps.push('link=copied')
    result.warnings.push('junction failed: ' + String(err.message))
  }
}

const linkedManifest = readJson(path.join(linkPath, 'package.json'))
result.package = { name: linkedManifest.name, version: linkedManifest.version, main: linkedManifest.main }
result.steps.push('verify=package-ok')

console.log(JSON.stringify(result, null, 2))
