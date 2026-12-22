import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { MediaInfoButton } from './MediaInfoButton.tsx'

const matroskaFormat = /Format : Matroska/

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('generates a Dolby Vision plot for the file opened in MediaInfo', async () => {
	const name = 'Fixture.mkv'
	const target = { kind: 'file', root: 'movies', path: `Fixture/${name}` } as const
	const png = 'iVBORw0KGgo='
	const request = vi
		.fn<typeof fetch>()
		.mockImplementation((input) =>
			Promise.resolve(
				new URL(String(input)).pathname.endsWith('/plot')
					? Response.json({ name, format: 'dv', png })
					: Response.json({ name, text: 'General\nFormat : Matroska' })
			)
		)
	vi.stubGlobal('fetch', request)
	render(<MediaInfoButton target={target} fileName={name} />)
	fireEvent.click(screen.getByRole('button', { name: `MediaInfo for ${name}` }))
	const dialog = within(await screen.findByRole('dialog'))
	await dialog.findByText(matroskaFormat)
	expect(request).toHaveBeenCalledTimes(1)
	fireEvent.click(dialog.getByRole('button', { name: 'Dolby Vision plot' }))
	expect((await dialog.findByRole('img', { name: `Dolby Vision brightness metadata by frame for ${name}` })).getAttribute('src')).toBe(
		`data:image/png;base64,${png}`
	)
	const [url, options] = request.mock.calls[1]
	expect(new URL(String(url)).pathname).toBe('/api/library/v1/mediainfo/plot')
	expect(JSON.parse(String(options?.body))).toEqual({ ...target, format: 'dv' })
})
