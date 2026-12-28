import { useLibraryMediaAction } from '@/api/libraryMedia'
import type {
	QBittorrentAddTorrentCommonInput,
	QBittorrentAddTorrentFromFileInput,
	QBittorrentAddTorrentFromMagnetInput,
} from '@/api/useAddTorrents'
import { useAddTorrents } from '@/api/useAddTorrents'
import { useGetCategories } from '@/api/useGetCategories'
import { useGetTags } from '@/api/useGetTags'
import type { TorrentAddOutcome, TorrentAddPreview } from '@/types/library-acquisition'
import type { ModalProps, SelectItemProps, Selection } from '@heroui/react'
import {
	Accordion,
	AccordionItem,
	Button,
	Checkbox,
	Divider,
	Drawer,
	DrawerBody,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	Form,
	Input,
	Link,
	Select,
	SelectItem,
	Tab,
	Tabs,
	Textarea,
} from '@heroui/react'
import type { ChangeEvent, FormEvent } from 'react'
import { memo, useCallback, useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { useLibraryCapabilities } from './library/LibraryLayout.tsx'
import { MediaError } from './library/mediaStatus.tsx'

export const TorrentAddModal = memo(({ isOpen, onOpenChange }: Pick<ModalProps, 'isOpen' | 'onOpenChange'>) => {
	const [selectedFiles, setSelectedFiles] = useState<FileList | null>(null)
	const [selectedTags, setSelectedTags] = useState<Selection>(new Set([]))
	const [addTorrent, isLoading] = useAddTorrents()
	const [categoriesOptions, setCategoriesOptions] = useState<SelectItemProps[]>([])
	const [tagsOptions, setTagsOptions] = useState<SelectItemProps[]>([])
	const [getCategories, isLoadingCategories] = useGetCategories()
	const [getTags, isLoadingTags] = useGetTags()
	const { sharedClient } = useLibraryCapabilities()
	const [verify, setVerify] = useState(false)
	const [tab, setTab] = useState('file')
	const [verificationError, setVerificationError] = useState<string>()
	const preview = useLibraryMediaAction<TorrentAddPreview>()
	const confirmation = useLibraryMediaAction<TorrentAddOutcome>()
	const { run: previewTorrent, reset: resetPreview } = preview
	const { reset: resetConfirmation } = confirmation
	const reviewed = sharedClient ? preview.data : undefined
	const verifyFile = sharedClient && verify && tab === 'file'

	const refreshCategories = useCallback(async () => {
		const categories = await getCategories()
		setCategoriesOptions(
			Object.entries(categories).map(([key, value]) => ({
				key,
				value: value.name,
				children: value.name,
			}))
		)
	}, [getCategories])
	const refreshTags = useCallback(async () => {
		const tags = await getTags()
		setTagsOptions(
			tags.map((tag) => ({
				key: tag,
				value: tag,
				children: tag,
			}))
		)
	}, [getTags])

	useEffect(() => {
		if (isOpen) {
			refreshCategories()
		}
	}, [refreshCategories, isOpen])

	useEffect(() => {
		if (isOpen) {
			refreshTags()
		}
	}, [refreshTags, isOpen])

	useEffect(() => {
		if (!(isOpen && sharedClient)) {
			resetPreview()
			resetConfirmation()
			setVerificationError(undefined)
		}
	}, [isOpen, sharedClient, resetPreview, resetConfirmation])

	const handleSubmit = useCallback(
		async (e: FormEvent<HTMLFormElement>) => {
			e.preventDefault()

			const data = Object.fromEntries(new FormData(e.currentTarget))
			const payload = formDataToCommonPayload(selectedTags, data)

			if ('urls' in data) {
				const p = payload as QBittorrentAddTorrentFromMagnetInput
				p.urls = data.urls.toString().split('\n')
				await addTorrent(p)
			} else if (verifyFile) {
				setVerificationError(undefined)
				if (selectedFiles?.length !== 1 || !payload.savepath?.startsWith('/')) {
					setVerificationError('Select one torrent file and enter its absolute save path.')
					return
				}
				const file = selectedFiles[0]
				const query = new URLSearchParams({
					name: file.name,
					savePath: payload.savepath,
					layout: payload.contentLayout ?? 'Original',
					start: payload.paused ? '0' : '1',
				})
				await previewTorrent(`manual-add-preview?${query}`, 'POST', file)
			} else if (selectedFiles && selectedFiles.length > 0) {
				const p = payload as QBittorrentAddTorrentFromFileInput
				p.torrents = selectedFiles
				await addTorrent(p)
			}
		},
		[addTorrent, selectedTags, selectedFiles, verifyFile, previewTorrent]
	)
	const handleFileChanged = useCallback((e: ChangeEvent<HTMLInputElement>) => {
		setSelectedFiles(e.target.files)
	}, [])

	return (
		<Drawer
			isOpen={isOpen}
			onOpenChange={onOpenChange}
			isDismissable={!confirmation.pending}
			isKeyboardDismissDisabled={confirmation.pending}
			scrollBehavior="inside"
			classNames={{ base: 'md:m-3 sm:rounded-none md:rounded-lg' }}
		>
			<DrawerContent>
				{(onClose) => (
					<>
						<Form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
							<DrawerHeader className="flex flex-col gap-1">Add a new torrent</DrawerHeader>
							<DrawerBody className="min-h-0 w-full">
								<div className={reviewed ? 'hidden' : 'contents'}>
									<Tabs selectedKey={tab} onSelectionChange={(key) => setTab(String(key))}>
										<Tab key="file" title="File">
											<Input
												label="Torrent file(s)"
												type="file"
												accept="application/x-bittorrent"
												onChange={handleFileChanged}
												multiple={true}
												required={true}
											/>
											{sharedClient && (
												<Checkbox className="mt-2" isSelected={verify} onValueChange={setVerify}>
													Verify the save path
												</Checkbox>
											)}
										</Tab>
										<Tab key="magnet" title="Magnets/URLs">
											<Textarea name="urls" label="URLs (one per line)" required={true} />
										</Tab>
									</Tabs>
									<Divider />
									<Checkbox name="automaticManagement" defaultSelected={true}>
										Automatic torrent management
									</Checkbox>
									<Checkbox name="startNow">Start torrents</Checkbox>
									<Checkbox name="addToTop">Add to top of queue</Checkbox>
									<Checkbox name="sequentialDownload">Download in sequential order</Checkbox>
									<Checkbox name="firstLastPiecesFirst">Download first and last piece first</Checkbox>
									<Checkbox name="rootFolder">Create the root folder</Checkbox>
									<Checkbox name="skipHashChecking">Skip hash checking</Checkbox>
									<Input name="saveLocation" label="Save files to location" />
									<Input name="cookie" label="Cookie" />
									<Input name="renameTorrent" label="Rename torrent" />
									<Select name="category" label="Category" isLoading={isLoadingCategories}>
										{categoriesOptions.map((option) => (
											<SelectItem {...option} key={option.key} />
										))}
									</Select>
									<Select
										label="Tags"
										defaultSelectedKeys={['none']}
										selectedKeys={selectedTags}
										onSelectionChange={setSelectedTags}
										selectionMode="multiple"
										autoCapitalize="on"
										isLoading={isLoadingTags}
									>
										{tagsOptions.map((option) => (
											<SelectItem {...option} key={option.key} />
										))}
									</Select>
									<Select name="stopCondition" label="Stop condition" defaultSelectedKeys={['None']}>
										<SelectItem key="None">None</SelectItem>
										<SelectItem key="MetadataReceived">Metadata received</SelectItem>
										<SelectItem key="FilesChecked">Files checked</SelectItem>
									</Select>
									<Select label="Content layout" name="contentLayout" defaultSelectedKeys={['Original']}>
										<SelectItem key="Original">Original</SelectItem>
										<SelectItem key="Subfolder">Create subfolder</SelectItem>
										<SelectItem key="NoSubfolder">Don't create subfolder</SelectItem>
									</Select>
									<Input
										name="downloadSpeedLimit"
										label="Limit download speed (0 for unlimited)"
										type="number"
										defaultValue="0"
										endContent={<span className="whitespace-nowrap">KiB/s</span>}
									/>
									<Input
										name="uploadSpeedLimit"
										label="Limit upload speed (0 for unlimited)"
										type="number"
										defaultValue="0"
										endContent={<span className="whitespace-nowrap">KiB/s</span>}
									/>
									<Input name="ratioLimit" label="Limit share ratio (-1 for unlimited)" type="number" defaultValue="-1" />
									<Input
										name="seedingTimeLimit"
										label="Limit share duration (-1 for unlimited)"
										type="number"
										defaultValue="-1"
										endContent={<span className="whitespace-nowrap">minutes</span>}
									/>
								</div>
								{verifyFile && !reviewed && (
									<p className="text-small text-default-600">
										Verification uses one torrent file, its save path, content layout, and start option. Clear the
										checkbox to apply the other add options.
									</p>
								)}
								<MediaError message={verificationError ?? preview.error ?? confirmation.error} />
								{reviewed && <VerifiedTorrentDetails preview={reviewed} result={confirmation.data} />}
							</DrawerBody>
							<DrawerFooter>
								<Button color="danger" variant="light" onPress={onClose} isDisabled={confirmation.pending}>
									Cancel
								</Button>
								{reviewed ? (
									<VerifiedTorrentActions
										preview={reviewed}
										result={confirmation.data}
										pending={confirmation.pending}
										onBack={() => {
											resetPreview()
											resetConfirmation()
										}}
										onConfirm={() => confirmation.run('adds', 'POST', { previewId: reviewed.id })}
									/>
								) : (
									<Button color="primary" type="submit" isLoading={isLoading || preview.pending}>
										{verifyFile ? 'Review file add' : 'Add torrent(s)'}
									</Button>
								)}
							</DrawerFooter>
						</Form>
					</>
				)}
			</DrawerContent>
		</Drawer>
	)
})

function VerifiedTorrentActions({
	preview,
	result,
	pending,
	onBack,
	onConfirm,
}: {
	preview: TorrentAddPreview
	result?: TorrentAddOutcome
	pending: boolean
	onBack: () => void
	onConfirm: () => void
}) {
	return (
		<>
			<Button variant="flat" onPress={onBack} isDisabled={pending}>
				Back to options
			</Button>
			{!preview.existing && (!result || result.status === 'pending') && (
				<Button color="primary" onPress={onConfirm} isLoading={pending}>
					{preview.confirmed || result ? 'Check status' : 'Confirm add'}
				</Button>
			)}
		</>
	)
}

function VerifiedTorrentDetails({ preview, result }: { preview: TorrentAddPreview; result?: TorrentAddOutcome }) {
	return (
		<section className="grid gap-3">
			<h2 className="font-semibold">{preview.release.name}</h2>
			<dl>
				<dt className="text-small font-medium">Save path</dt>
				<dd className="break-all font-mono text-small">{result?.savePath ?? preview.savePath}</dd>
			</dl>
			{preview.paths.length > 0 && (
				<Accordion
					isCompact={true}
					disableAnimation={true}
					showDivider={false}
					className="px-0"
					itemClasses={{ title: 'text-small' }}
				>
					<AccordionItem key="files" title={`Files (${preview.paths.length})`}>
						<ul className="list-inside list-disc break-all font-mono text-small">
							{preview.paths.map((path) => (
								<li key={path}>{path}</li>
							))}
						</ul>
					</AccordionItem>
				</Accordion>
			)}
			{(result || preview.existing) && (
				<>
					<output className="text-small">{result?.message ?? 'This torrent is already in qBittorrent.'}</output>
					<Link
						as={RouterLink}
						size="sm"
						color="primary"
						underline="always"
						to={`/library/add-history?job=${encodeURIComponent(preview.id)}`}
					>
						Add history
					</Link>
				</>
			)}
		</section>
	)
}

function formDataToCommonPayload(selectedTags: Selection, data: Record<string, FormDataEntryValue>): QBittorrentAddTorrentCommonInput {
	const tags = Array.from(selectedTags).map((t) => t.toString())
	return {
		addToTopOfQueue: 'addToTop' in data,
		autoTMM: 'automaticManagement' in data,
		category: 'category' in data ? data.category.toString() : undefined,
		contentLayout:
			'contentLayout' in data ? (data.contentLayout.toString() as QBittorrentAddTorrentCommonInput['contentLayout']) : undefined,
		cookie: 'cookie' in data ? data.cookie.toString() : undefined,
		dlLimit: 'downloadSpeedLimit' in data ? Number(data.downloadSpeedLimit) : undefined,
		firstLastPiecePrio: 'firstLastPiecesFirst' in data,
		paused: !('startNow' in data),
		ratioLimit: 'ratioLimit' in data ? Number(data.ratioLimit) : undefined,
		rename: 'renameTorrent' in data ? data.renameTorrent.toString() : undefined,
		root_folder: 'rootFolder' in data,
		savepath: 'saveLocation' in data ? data.saveLocation.toString() : undefined,
		seedingTimeLimit: 'seedingTimeLimit' in data ? Number(data.seedingTimeLimit) : undefined,
		sequentialDownload: 'sequentialDownload' in data,
		skip_checking: 'skipHashChecking' in data,
		tags: tags.length > 0 ? tags : undefined,
		upLimit: 'uploadSpeedLimit' in data ? Number(data.uploadSpeedLimit) : undefined,
	}
}
