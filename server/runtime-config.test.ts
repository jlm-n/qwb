// @vitest-environment node

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readQwbConfig } from './runtime-config.ts'

let scratch: string
let legacyFile: string

beforeEach(async () => {
	scratch = await mkdtemp(join(tmpdir(), 'qwb-runtime-config-'))
	legacyFile = join(scratch, '.env')
})

afterEach(async () => {
	await rm(scratch, { recursive: true, force: true })
})

test('reads qwb.conf beside the database and preserves Docker env-file values', async () => {
	const configPath = join(scratch, 'qwb.conf')
	const database = join(scratch, 'inventory.sqlite')
	await writeFile(legacyFile, 'QWB_PORT=5173\nQWB_AITHER_TOKEN=legacy-token\nQWB_LIBRARY_ENABLED=0\n')
	await writeFile(
		configPath,
		'\uFEFF# Example\r\nQWB_PORT=5174\r\nQWB_LIBRARY_ENABLED=1\r\nBETTER_AUTH_SECRET=literal #$="secret"\r\nQWB_MONITORING_MOUNTS=[{"label":"Media","path":"/movies"}]\r\n'
	)
	const { loadedPath, settings } = readQwbConfig({ QWB_LIBRARY_DATABASE: database, QWB_LIBRARY_ENABLED: '0' }, legacyFile)
	expect(loadedPath).toBe(configPath)
	expect(settings).toMatchObject({
		QWB_PORT: '5174',
		QWB_LIBRARY_DATABASE: database,
		QWB_LIBRARY_ENABLED: '0',
		QWB_AITHER_TOKEN: 'legacy-token',
		BETTER_AUTH_SECRET: 'literal #$="secret"',
		QWB_MONITORING_MOUNTS: '[{"label":"Media","path":"/movies"}]',
	})
})

test('allows an explicit file to configure the Docker listen address and database paths', async () => {
	const configPath = join(scratch, 'custom.conf')
	const database = join(scratch, 'auth.sqlite')
	await writeFile(configPath, `QWB_PORT=15173\nQWB_AUTH_DATABASE=${database}\n`)
	const { loadedPath, settings } = readQwbConfig({ QWB_DOCKER: '1', QWB_CONFIG_PATH: configPath }, legacyFile)
	expect(loadedPath).toBe(configPath)
	expect(settings).toMatchObject({
		QWB_BIND_HOST: '0.0.0.0',
		QWB_PORT: '15173',
		QWB_AUTH_DATABASE: database,
		QWB_LIBRARY_DATABASE: '/data/inventory.sqlite',
		QWB_MONITORING_DATABASE: '/data/monitoring.sqlite',
	})
})

test('allows a missing default file but reports missing or malformed explicitly selected files', async () => {
	const configPath = join(scratch, 'qwb.conf')
	const database = join(scratch, 'inventory.sqlite')
	await writeFile(legacyFile, 'QWB_PORT=5174\n')
	expect(readQwbConfig({ QWB_LIBRARY_DATABASE: database }, legacyFile)).toEqual({
		loadedPath: undefined,
		settings: { QWB_LIBRARY_DATABASE: database, QWB_PORT: '5174' },
	})
	expect(() => readQwbConfig({ QWB_CONFIG_PATH: configPath }, legacyFile)).toThrow('Could not read QWB configuration')
	await writeFile(configPath, '# Example\nSECRET value\n')
	expect(() => readQwbConfig({ QWB_CONFIG_PATH: configPath }, legacyFile)).toThrow(
		`Expected KEY=value in QWB configuration at ${configPath}, line 2.`
	)
})
