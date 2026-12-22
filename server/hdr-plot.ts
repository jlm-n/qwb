import { spawn, type SpawnOptions } from 'node:child_process'
import { type FileHandle, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { MediaHdrPlotFormat, MediaHdrPlotResult } from '../src/types/media-info.ts'
import { MediaCatalogError } from './media-catalog.ts'
import { withMediaInput } from './mediainfo.ts'

const PLOT_TIMEOUT_MS = 5 * 60_000
const MAX_METADATA_BYTES = 256 * 1024 * 1024
const MAX_PNG_BYTES = 4 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

const formats = {
	dv: { label: 'Dolby Vision', tool: 'dovi_tool', command: 'extract-rpu', suffix: 'bin' },
	hdr10plus: { label: 'HDR10+', tool: 'hdr10plus_tool', command: 'extract', suffix: 'json' },
} as const

type WithMediaFile = <T>(target: unknown, run: (handle: FileHandle, name: string) => Promise<T>) => Promise<T>

function readFormat(body: unknown): MediaHdrPlotFormat {
	const format = typeof body === 'object' && body !== null && 'format' in body ? body.format : undefined
	if (format === undefined) {
		return 'dv'
	}
	if (format === 'dv' || format === 'hdr10plus') {
		return format
	}
	throw new MediaCatalogError(400, 'Select Dolby Vision or HDR10+ for the plot.')
}

function runCommand(binary: string, args: string[], options: SpawnOptions) {
	const child = spawn(binary, args, options)
	const exit = new Promise<{ code: number | null; error?: NodeJS.ErrnoException }>((resolve) => {
		let error: NodeJS.ErrnoException | undefined
		child.once('error', (failure) => {
			error = failure
		})
		child.once('close', (code) => resolve({ code, error }))
	})
	return { child, exit }
}

function verifyCommand(exit: Awaited<ReturnType<typeof runCommand>['exit']>, binary: string) {
	if (exit.error?.code === 'ENOENT') {
		throw new MediaCatalogError(503, `${binary} is required to generate this plot.`)
	}
	if (exit.error && exit.error.name !== 'AbortError') {
		throw new MediaCatalogError(502, `Could not start ${binary}.`)
	}
}

async function extractMetadata(
	file: { handle: FileHandle; path: string },
	metadata: string,
	format: MediaHdrPlotFormat,
	options: SpawnOptions
) {
	const { command, tool } = formats[format]
	const extractor = runCommand(tool, [command, '-o', metadata, '-'], { ...options, stdio: ['pipe', 'ignore', 'ignore'] })
	const ffmpeg = runCommand(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-protocol_whitelist',
			'file,pipe',
			'-format_whitelist',
			'matroska,mov,hevc,mpegts',
			'-i',
			file.path,
			'-map',
			'0:V:0',
			'-c:v',
			'copy',
			'-bsf:v',
			'hevc_mp4toannexb',
			'-f',
			'hevc',
			'pipe:1',
		],
		{ ...options, stdio: ['ignore', 'pipe', 'ignore', file.handle.fd] }
	)
	const piping =
		ffmpeg.child.stdout && extractor.child.stdin && pipeline(ffmpeg.child.stdout, extractor.child.stdin).catch(() => undefined)
	const [read, extract] = await Promise.all([ffmpeg.exit, extractor.exit, piping])
	options.signal?.throwIfAborted()
	verifyCommand(read, 'ffmpeg')
	verifyCommand(extract, tool)
	if (read.code !== 0 || extract.code !== 0) {
		const hint = format === 'hdr10plus' ? ' HDR10 uses static metadata and has no per-frame metadata to plot.' : ''
		throw new MediaCatalogError(422, `No usable ${formats[format].label} metadata was found in the selected HEVC video track.${hint}`)
	}
}

async function readPlot(path: string) {
	const size = await stat(path).then(
		(file) => file.size,
		() => 0
	)
	if (size < PNG_SIGNATURE.length || size > MAX_PNG_BYTES) {
		throw new MediaCatalogError(422, 'The HDR tool returned an empty or oversized plot.')
	}
	const image = await readFile(path)
	if (!image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
		throw new MediaCatalogError(422, 'The HDR tool returned an invalid plot.')
	}
	return image.toString('base64')
}

async function plotFile(
	file: { handle: FileHandle; path: string },
	format: MediaHdrPlotFormat,
	binaryPath: string | undefined,
	clientSignal?: AbortSignal
) {
	const directory = await mkdtemp(join(tmpdir(), 'qwb-hdr-plot-'))
	const metadata = join(directory, `source.${formats[format].suffix}`)
	const timeLimit = AbortSignal.timeout(PLOT_TIMEOUT_MS)
	const outputLimit = new AbortController()
	const signal = AbortSignal.any(clientSignal ? [clientSignal, timeLimit, outputLimit.signal] : [timeLimit, outputLimit.signal])
	const output = join(directory, 'plot.png')
	const options = { signal, killSignal: 'SIGKILL', env: { PATH: binaryPath, LANG: 'C.UTF-8' } } satisfies SpawnOptions
	const monitor = setInterval(() => {
		stat(metadata).then(
			(file) => {
				if (file.size > MAX_METADATA_BYTES) {
					outputLimit.abort()
				}
			},
			() => undefined
		)
	}, 250)
	try {
		await extractMetadata(file, metadata, format, options)
		if (
			(await stat(metadata).then(
				(file) => file.size,
				() => 0
			)) > MAX_METADATA_BYTES
		) {
			outputLimit.abort()
		}
		signal.throwIfAborted()
		const { label, tool } = formats[format]
		const result = await runCommand(tool, ['plot', metadata, '-t', `${label} brightness metadata`, '-o', output], {
			...options,
			stdio: 'ignore',
		}).exit
		signal.throwIfAborted()
		verifyCommand(result, tool)
		if (result.code !== 0) {
			throw new MediaCatalogError(422, `Could not plot the ${label} metadata for this video.`)
		}
		return await readPlot(output)
	} catch (error) {
		if (outputLimit.signal.aborted) {
			throw new MediaCatalogError(422, 'The extracted HDR metadata exceeds the maximum size for a plot.')
		}
		if (timeLimit.aborted) {
			throw new MediaCatalogError(504, 'Generating this HDR plot timed out.')
		}
		throw error
	} finally {
		clearInterval(monitor)
		await rm(directory, { recursive: true, force: true })
	}
}

export function createHdrPlot(withFile: WithMediaFile, binaryPath: string | undefined) {
	let plotting = false
	return async (body: unknown, signal?: AbortSignal): Promise<MediaHdrPlotResult> => {
		const format = readFormat(body)
		if (plotting) {
			throw new MediaCatalogError(429, 'An HDR plot is running. Try again when it finishes.')
		}
		plotting = true
		try {
			return await withFile(body, (handle, name) =>
				withMediaInput(name, async (path) => ({ name, format, png: await plotFile({ handle, path }, format, binaryPath, signal) }))
			)
		} finally {
			plotting = false
		}
	}
}
