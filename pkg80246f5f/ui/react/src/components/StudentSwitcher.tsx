/*
 * Top-bar control that switches which demo student the app is acting as.
 */

import { ChevronDown, UserRound } from 'lucide-react';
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
import { useStudent } from '@/contexts/student-context';
import { initials } from '@/lib/format';

export default function StudentSwitcher() {
  const { students, student, setStudentId } = useStudent();
  const navigate = useNavigate();

  if (!student) return null;

  return (
    <DropdownMenu align="end">
      <DropdownMenuTrigger>
        <MenuButton variant="ghost" appearance="secondary" trailingIcon={<ChevronDown />} aria-label="Switch student" className="h-10">
          <span className="flex items-center gap-2">
            <Avatar type="initials" shape="circle" initials={initials(student.name)} className="size-6" />
            <span className="hidden text-left sm:block">
              <span className="block text-c3-bold-label-l3 leading-tight">{student.name}</span>
              <span className="block text-[11px] leading-tight text-muted-foreground">
                {[student.classYear, student.major].filter(Boolean).join(' · ')}
              </span>
            </span>
          </span>
        </MenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuLabel>Demo students</DropdownMenuLabel>
      {students.map((s) => (
        <DropdownMenuItem
          key={s.id}
          value={s.id}
          label={s.name}
          subLabel={[s.classYear, s.major].filter(Boolean).join(' · ')}
          onSelect={() => setStudentId(s.id)}
        />
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem value="__profile" label="Edit my profile" leftIcon={<UserRound />} onSelect={() => navigate('/profile')} />
    </DropdownMenu>
  );
}
