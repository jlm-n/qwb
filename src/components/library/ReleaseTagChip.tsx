import { Chip, type ChipProps } from '@heroui/react'
import clsx from 'clsx'

export type ReleaseTagFilter = 'resolution' | 'group' | 'format' | 'type' | 'codec'
export type ReleaseTag = { filter: ReleaseTagFilter; key: string; label: string }

const releaseTagTints = new Map([
	['2160p', '[--tag-color:hsl(var(--heroui-primary-700))] dark:[--tag-color:hsl(var(--heroui-primary-500))]'],
	['1080p', '[--tag-color:theme(colors.blue.800)] dark:[--tag-color:theme(colors.blue.300)]'],
	['720p', '[--tag-color:theme(colors.teal.800)] dark:[--tag-color:theme(colors.teal.300)]'],
	['h264', '[--tag-color:theme(colors.sky.800)] dark:[--tag-color:theme(colors.sky.300)]'],
	['h265', '[--tag-color:theme(colors.indigo.800)] dark:[--tag-color:theme(colors.indigo.300)]'],
	['av1', '[--tag-color:theme(colors.pink.800)] dark:[--tag-color:theme(colors.pink.300)]'],
	['dolby-vision', '[--tag-color:theme(colors.fuchsia.800)] dark:[--tag-color:theme(colors.fuchsia.300)]'],
	['hdr', '[--tag-color:theme(colors.yellow.800)] dark:[--tag-color:theme(colors.yellow.300)]'],
	['encode', '[--tag-color:theme(colors.rose.800)] dark:[--tag-color:theme(colors.rose.300)]'],
	['full-disc', '[--tag-color:theme(colors.violet.800)] dark:[--tag-color:theme(colors.violet.300)]'],
	['web-dl', '[--tag-color:theme(colors.green.800)] dark:[--tag-color:theme(colors.green.300)]'],
	['webrip', '[--tag-color:theme(colors.lime.800)] dark:[--tag-color:theme(colors.lime.300)]'],
	['remux', '[--tag-color:theme(colors.orange.800)] dark:[--tag-color:theme(colors.orange.300)]'],
	['hdtv', '[--tag-color:theme(colors.cyan.800)] dark:[--tag-color:theme(colors.cyan.300)]'],
])

export function ReleaseTagChip({
	tag,
	selected,
	onToggle,
}: {
	tag: ReleaseTag
	selected: boolean
	onToggle?: () => void
}) {
	const isGroup = tag.filter === 'group'
	const tint = isGroup ? undefined : releaseTagTints.get(tag.key)
	const props = {
		size: 'sm',
		variant: selected ? 'solid' : 'flat',
		color: isGroup && selected ? 'primary' : 'default',
		className: clsx(
			'max-w-full',
			onToggle &&
				'cursor-pointer hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
			!isGroup && 'shrink-0',
			tint && [
				tint,
				selected
					? 'bg-[color:var(--tag-color)] text-white dark:text-slate-950'
					: 'bg-[color:color-mix(in_srgb,var(--tag-color)_16%,transparent)] text-[color:var(--tag-color)]',
			]
		),
		classNames: { content: 'truncate' },
		title: tag.label,
		children: tag.label,
	} satisfies ChipProps
	return onToggle ? (
		<Chip {...props} as="button" type="button" aria-pressed={selected} onClick={onToggle} />
	) : (
		<Chip {...props} as="span" />
	)
}
