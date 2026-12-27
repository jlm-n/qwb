import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { Autocomplete, AutocompleteItem, Button, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@heroui/react'
import prettyBytes from 'pretty-bytes'
import { useMemo, useState } from 'react'

interface CopyTorrentMappingsProps {
	targets: readonly QBittorrentTorrentFile[]
	sources: readonly QBittorrentTorrentFile[]
	mapping: ReadonlyMap<number, number>
	onMappingChange: (targetIndex: number, sourceIndex: number | undefined) => void
	isDisabled: boolean
}

function fileDetails(index: number, size: number) {
	return `#${index} · ${prettyBytes(size)}`
}

function FileReference({ file }: { file: QBittorrentTorrentFile }) {
	return (
		<>
			<span className="block [overflow-wrap:anywhere]">{file.name}</span>
			<span className="block text-tiny tabular-nums text-default-600">{fileDetails(file.index, file.size)}</span>
		</>
	)
}

export function CopyTorrentMappings({ targets, sources, mapping, onMappingChange, isDisabled }: CopyTorrentMappingsProps) {
	const [editingIndex, setEditingIndex] = useState<number>()
	const sourceByIndex = useMemo(() => new Map(sources.map((source) => [source.index, source])), [sources])
	const unavailableKeys = useMemo(
		() => [...mapping].flatMap(([target, source]) => (target === editingIndex ? [] : [String(source)])),
		[editingIndex, mapping]
	)
	const mappedCount = targets.filter(({ index }) => sourceByIndex.has(mapping.get(index) ?? -1)).length

	return (
		<div className="flex min-w-0 flex-col gap-2">
			<output className="text-small text-default-600">
				{mappedCount} mapped · {targets.length - mappedCount} unmapped
			</output>
			<Table
				aria-label="File mappings"
				isHeaderSticky={true}
				isKeyboardNavigationDisabled={true}
				classNames={{
					wrapper: 'qwb-table-surface max-h-72 border border-divider p-0 shadow-none',
					table: 'table-fixed text-left text-small',
					tbody: 'divide-y divide-divider',
					td: 'px-3 py-2 align-top font-normal',
				}}
			>
				<TableHeader>
					<TableColumn isRowHeader={true}>Target file</TableColumn>
					<TableColumn>Source file</TableColumn>
				</TableHeader>
				<TableBody>
					{targets.map((target) => {
						const source = sourceByIndex.get(mapping.get(target.index) ?? -1)
						const editing = target.index === editingIndex && !isDisabled
						const action = source ? 'Change source' : 'Choose source'
						return (
							<TableRow key={target.index}>
								<TableCell>
									<FileReference file={target} />
								</TableCell>
								<TableCell>
									{source ? <FileReference file={source} /> : <span className="text-default-600">Unmapped</span>}
									{editing && (
										<Autocomplete
											aria-label="Source file"
											placeholder="Search source files"
											className="mt-2"
											size="sm"
											autoFocus={true}
											defaultItems={sources}
											disabledKeys={unavailableKeys}
											itemHeight={48}
											inputProps={{ classNames: { inputWrapper: 'qwb-glass-control' } }}
											popoverProps={{ classNames: { content: 'qwb-glass-menu' } }}
											onSelectionChange={(key) => {
												if (key !== null) {
													onMappingChange(target.index, Number(key))
													setEditingIndex(undefined)
												}
											}}
										>
											{(file) => (
												<AutocompleteItem
													key={String(file.index)}
													className="h-12"
													textValue={`${file.name} ${fileDetails(file.index, file.size)}`}
												>
													<span className="block truncate" title={file.name}>
														{file.name}
													</span>
													<span className="block text-tiny tabular-nums text-default-600">
														{fileDetails(file.index, file.size)}
													</span>
												</AutocompleteItem>
											)}
										</Autocomplete>
									)}
									<div className="mt-1 flex flex-wrap gap-1">
										<Button
											aria-label={`${editing ? 'Cancel mapping' : action} for ${target.name}`}
											size="sm"
											variant="light"
											isDisabled={isDisabled}
											onPress={() => setEditingIndex(editing ? undefined : target.index)}
										>
											{editing ? 'Cancel' : action}
										</Button>
										{source && (
											<Button
												aria-label={`Skip ${target.name}`}
												size="sm"
												variant="light"
												isDisabled={isDisabled}
												onPress={() => {
													onMappingChange(target.index, undefined)
													setEditingIndex(undefined)
												}}
											>
												Skip
											</Button>
										)}
									</div>
								</TableCell>
							</TableRow>
						)
					})}
				</TableBody>
			</Table>
		</div>
	)
}
