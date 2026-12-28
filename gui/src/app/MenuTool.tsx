import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Tooltip, TooltipPopup, TooltipTrigger } from '../design/index.js';

const TOOL = 'inline-flex h-8 min-w-6 max-w-10 flex-1 items-center justify-center rounded-md text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary';

type MenuToolProps = {
  label: string;
  /** Said after the label, in the tooltip and to a screen reader: "2 of 5". */
  count?: ReactNode;
  icon: ReactNode;
  current: boolean;
} & ({ to: string; onClick: () => void } | { to?: undefined; onClick: (event: MouseEvent<HTMLButtonElement>) => void });

/** A place of the open workspace, as an icon in the one row of tools. Its name is in the tooltip. */
export function MenuTool({ label, count, icon, current, ...action }: MenuToolProps) {
  const name = count ? `${label} ${count}` : label;
  const common = { 'aria-label': name, 'aria-current': current ? 'page' as const : undefined, className: TOOL };
  return <Tooltip>
    <TooltipTrigger render={action.to !== undefined
      ? <Link {...common} to={action.to} onClick={action.onClick}>{icon}</Link>
      : <button {...common} type="button" onClick={action.onClick}>{icon}</button>} />
    <TooltipPopup side="bottom">{name}</TooltipPopup>
  </Tooltip>;
}
