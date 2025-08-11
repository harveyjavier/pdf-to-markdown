<script lang="ts">
	import { Progress as ProgressPrimitive } from "bits-ui";
	import { cn } from "$lib/utils/style";
	import type { WithoutChildrenOrChild } from "$lib/utils";

	let {
		ref = $bindable(null),
		class: className,
		max = 100,
		value,
		...restProps
	}: WithoutChildrenOrChild<ProgressPrimitive.RootProps> = $props();
</script>

<ProgressPrimitive.Root
	bind:ref
	data-slot="progress"
	class={cn(
		"bg-primary/20 relative h-2 w-full overflow-hidden rounded-full",
		className,
	)}
	{value}
	{max}
	{...restProps}
>
	<div
		data-slot="progress-indicator"
		class={cn(
			"bg-primary h-full flex-1 transition-all relative",
			value === null || value === undefined ? "indeterminate" : "",
		)}
		style={value === null || value === undefined
			? ""
			: `transform: translateX(-${100 - (100 * (value ?? 0)) / (max ?? 1)}%)`}
	></div>
</ProgressPrimitive.Root>

<style>
	/* Moving bar */
	@keyframes indeterminate {
		0% {
			transform: translateX(-100%) scaleX(0.3);
		}
		40% {
			transform: translateX(0%) scaleX(0.4);
		}
		100% {
			transform: translateX(100%) scaleX(0.3);
		}
	}

	/* Stripe animation */
	@keyframes stripe {
		0% {
			background-position: 0 0;
		}
		100% {
			background-position: 16px 0;
		}
	}

	.indeterminate {
		animation: indeterminate 1.5s ease-in-out infinite;
		overflow: hidden;
	}

	.indeterminate::before {
		content: "";
		position: absolute;
		inset: 0;
		background-image: repeating-linear-gradient(
			45deg,
			transparent,
			transparent 4px,
			rgba(255, 255, 255, 0.2) 4px,
			rgba(255, 255, 255, 0.2) 8px
		);
		background-size: 16px 16px;
		animation: stripe 0.8s linear infinite;
	}
</style>
