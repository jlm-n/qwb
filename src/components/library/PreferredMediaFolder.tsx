import { useLibraryMediaAction } from '@/api/libraryMedia'
import type { MediaTitle, MediaTitleDetail } from '@/types/library-media'
import { Button } from '@heroui/react'
import { useState } from 'react'
import { MediaError } from './mediaStatus.tsx'

export function PreferredMediaFolder({ title, onSaved }: { title: MediaTitle; onSaved: () => void }) {
	const folders = title.observedFolders ?? []
	const preferred = title.preferredFolder ?? ''
	const [selection, setSelection] = useState<string>()
	const selected = selection ?? preferred
	const save = useLibraryMediaAction<MediaTitleDetail>()
	const unavailablePreference = preferred && !folders.includes(preferred)
	const root = title.kind === 'movie' ? '/movies' : '/tvshows'

	if (folders.length < 2 && !preferred) {
		return null
	}

	return (
		<div className="flex flex-col gap-2 rounded-medium border border-divider px-3 py-2 text-small">
			<form
				className="flex flex-wrap items-end gap-2"
				onSubmit={async (event) => {
					event.preventDefault()
					const result = await save.run(`titles/${encodeURIComponent(title.key)}/preferred-folder`, 'PUT', {
						folder: selected || null,
					})
					if (result) {
						onSaved()
					}
				}}
			>
				<label className="flex min-w-0 flex-col gap-1">
					Preferred download folder
					<select
						className="min-w-0 rounded-small border border-divider bg-content1 px-2 py-1.5"
						value={selected}
						onChange={(event) => setSelection(event.target.value)}
						disabled={save.pending}
					>
						<option value="">{folders.length > 1 ? 'Choose a folder' : 'Use the automatic destination'}</option>
						{unavailablePreference && (
							<option value={preferred}>
								{root}/{preferred} (last chosen)
							</option>
						)}
						{folders.map((folder) => (
							<option key={folder} value={folder}>
								{root}/{folder}
							</option>
						))}
					</select>
				</label>
				<Button size="sm" type="submit" variant="flat" isLoading={save.pending} isDisabled={selected === preferred}>
					Save folder
				</Button>
			</form>
			{folders.length > 1 && !preferred && (
				<p className="text-warning-700">Choose a download folder before adding torrents for this title.</p>
			)}
			<MediaError message={save.error} />
		</div>
	)
}
