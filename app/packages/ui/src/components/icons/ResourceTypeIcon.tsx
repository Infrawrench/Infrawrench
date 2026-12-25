import { createElement } from "react";
import { NODES, RESOURCE_ICON_KEYS } from "./resource-type-paths";
export { RESOURCE_ICON_KEYS, inferIconKey } from "./resource-type-paths";

export interface ResourceTypeIconProps {
  iconKey?: string | undefined;
  className?: string | undefined;
  size?: number | string | undefined;
  /** Thinner strokes for an icon drawn large. */
  strokeWidth?: number | undefined;
}

export function ResourceTypeIcon({
  iconKey,
  className,
  size = 24,
  strokeWidth = 2,
}: ResourceTypeIconProps) {
  // `box` for a type with no key, which is what a resource is when all we know
  // about it is that it is a resource.
  const name = (iconKey && RESOURCE_ICON_KEYS[iconKey]) || "box";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {NODES[name].map(([tag, attrs], index) => createElement(tag, { key: index, ...attrs }))}
    </svg>
  );
}
