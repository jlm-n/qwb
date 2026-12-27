import { Input } from '@heroui/react'
import { IconSearch } from '@tabler/icons-react'

export function SearchInput({
	label,
	placeholder = label,
	value,
	onChange,
	maxLength,
	error,
	compact = false,
	className,
}: {
	label: string
	placeholder?: string
	value: string
	onChange: (value: string) => void
	maxLength?: number
	error?: string
	compact?: boolean
	className?: string
}) {
	return (
		<Input
			aria-label={label}
			className={className ?? (compact ? 'min-w-0 flex-1 md:max-w-sm' : 'w-full sm:max-w-sm')}
			classNames={{ inputWrapper: 'qwb-glass-control', input: 'max-md:text-base' }}
			errorMessage={error}
			isClearable={true}
			isInvalid={Boolean(error)}
			maxLength={maxLength}
			placeholder={placeholder}
			startContent={<IconSearch aria-hidden={true} className="size-4 text-default-500" />}
			value={value}
			onValueChange={onChange}
		/>
	)
}
