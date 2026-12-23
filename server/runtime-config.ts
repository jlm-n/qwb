import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { config } from 'dotenv'

const lineEnding = /\r?\n/
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/

function readConfigFile(path: string, required: boolean) {
	let contents: string
	try {
		contents = readFileSync(path, 'utf8')
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code
		if (!required && code === 'ENOENT') {
			return undefined
		}
		throw new Error(`Could not read QWB configuration at ${path} (${code ?? 'read error'}).`)
	}

	const settings: NodeJS.ProcessEnv = Object.create(null)
	for (const [index, rawLine] of contents.split(lineEnding).entries()) {
		const line = rawLine.trimStart()
		if (!line || line.startsWith('#')) {
			continue
		}
		const separator = line.indexOf('=')
		const name = line.slice(0, separator)
		if (separator < 1 || !variableName.test(name)) {
			throw new Error(`Expected KEY=value in QWB configuration at ${path}, line ${index + 1}.`)
		}
		settings[name] = line.slice(separator + 1)
	}
	return settings
}

export function readQwbConfig(environment = process.env, localFile: string | URL = new URL('../tools/.env', import.meta.url)) {
	const local = config({ path: localFile, processEnv: {}, quiet: true })
	if (local.error && local.error.code !== 'ENOENT') {
		throw local.error
	}

	const bootstrap = { ...local.parsed, ...environment }
	const docker = environment.QWB_DOCKER === '1'
	const override = bootstrap.QWB_CONFIG_PATH?.trim()
	const database = [bootstrap.QWB_LIBRARY_DATABASE, bootstrap.QWB_AUTH_DATABASE, bootstrap.QWB_MONITORING_DATABASE].find(
		(path) => path && path !== ':memory:'
	)
	const defaultDir = docker ? '/data' : '.qwb-library'
	const configPath = resolve(override || join(database ? dirname(database) : defaultDir, 'qwb.conf'))
	const file = readConfigFile(configPath, Boolean(override))
	const defaults = docker
		? {
				QWB_BIND_HOST: '0.0.0.0',
				QWB_LIBRARY_DATABASE: '/data/inventory.sqlite',
				QWB_AUTH_DATABASE: '/data/auth.sqlite',
				QWB_MONITORING_DATABASE: '/data/monitoring.sqlite',
			}
		: {}
	const settings = { ...defaults, ...local.parsed, ...file, ...environment }
	return { settings, loadedPath: file ? configPath : undefined }
}
