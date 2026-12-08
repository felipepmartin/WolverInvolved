/*
 * Top-bar control for the recruiter portal: which club the demo recruiter is signed in as.
 */

import { Building2, ChevronDown } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Avatar } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import MenuButton from '@/components/MenuButton';
import { useRecruiter } from '@/contexts/recruiter-context';
import { initials } from '@/lib/format';

export default function ClubSwitcher() {
  const { clubs, club, setClubId } = useRecruiter();
  const navigate = useNavigate();

  if (!club) return null;

  return (
    <DropdownMenu align="end" className="max-h-[70vh] overflow-y-auto">
      <DropdownMenuTrigger>
        <MenuButton
          variant="ghost"
          appearance="secondary"
          trailingIcon={<ChevronDown />}
          aria-label="Switch club"
          className="h-10"
        >
          <span className="flex items-center gap-2">
            <Avatar type="initials" shape="rounded" initials={initials(club.name)} className="size-6" />
            <span className="hidden text-left sm:block">
              <span className="block text-c3-bold-label-l3 leading-tight">{club.name}</span>
              <span className="block text-[11px] leading-tight text-muted-foreground">Recruiter</span>
            </span>
          </span>
        </MenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuLabel>Sign in as a club (demo)</DropdownMenuLabel>
      {clubs.map((c) => (
        <DropdownMenuItem
          key={c.id}
          value={c.id}
          label={c.name}
          subLabel={(c.clubTypes ?? []).join(' · ')}
          onSelect={() => setClubId(c.id)}
        />
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        value="__profile"
        label="Edit club profile"
        leftIcon={<Building2 />}
        onSelect={() => navigate('/recruiter/profile')}
      />
    </DropdownMenu>
  );
}
