/*
 * Copyright 2009-2026 C3 AI (www.c3.ai). All Rights Reserved.
 * Confidential and Proprietary C3 Materials.
 * This material, including without limitation any software, is the confidential trade secret and proprietary
 * information of C3 and its licensors. Reproduction, use and/or distribution of this material in any form is
 * strictly prohibited except as set forth in a written license agreement with C3 and/or its authorized distributors.
 * This material may be covered by one or more patents or pending patent applications.
 */

import {
  Building2,
  CalendarDays,
  CalendarRange,
  ClipboardList,
  Compass,
  Send,
  UserRound,
  UsersRound,
} from 'lucide-react';

import { NavigationItem } from '@/types/navigation';

/**
 * Navigation configuration for WolverInvolved. Each `path` matches a route in App.tsx.
 */
export const navigationConfig: NavigationItem[] = [
  {
    id: 'clubs',
    path: '/clubs',
    icon: Compass,
    iconActive: Compass,
    label: 'Discover Clubs',
    tooltip: 'Search and explore clubs',
  },
  {
    id: 'tracker',
    path: '/tracker',
    icon: ClipboardList,
    iconActive: ClipboardList,
    label: 'Application Tracker',
    tooltip: 'Clubs you saved and where you are in each process',
  },
  {
    id: 'calendar',
    path: '/calendar',
    icon: CalendarDays,
    iconActive: CalendarDays,
    label: 'Calendar',
    tooltip: 'Recruiting events and application deadlines',
  },
  {
    id: 'profile',
    path: '/profile',
    icon: UserRound,
    iconActive: UserRound,
    label: 'My Profile',
    tooltip: 'Your recruiting profile and interests',
  },
];

/**
 * Navigation for the club recruiter portal (every route under /recruiter). {@link SideNav} shows it instead of
 * {@link navigationConfig} while a recruiter page is open.
 */
export const recruiterNavigationConfig: NavigationItem[] = [
  {
    id: 'recruiter-candidates',
    path: '/recruiter/candidates',
    icon: UsersRound,
    iconActive: UsersRound,
    label: 'Candidates',
    tooltip: 'Interested and matching students, and where they are in your pipeline',
  },
  {
    id: 'recruiter-calendar',
    path: '/recruiter/calendar',
    icon: CalendarRange,
    iconActive: CalendarRange,
    label: 'Calendar',
    tooltip: 'Your events, RSVP lists, check-in, and announcements',
  },
  {
    id: 'recruiter-outreach',
    path: '/recruiter/outreach',
    icon: Send,
    iconActive: Send,
    label: 'Outreach',
    tooltip: 'Message templates, AI drafting, and sending to students',
  },
  {
    id: 'recruiter-profile',
    path: '/recruiter/profile',
    icon: Building2,
    iconActive: Building2,
    label: 'Club Profile',
    tooltip: 'Description, recruiting dates, interview rounds, tags, and contacts',
  },
];

/**
 * Helper function to add navigation item dynamically
 */
export const addNavigationItem = (item: NavigationItem) => {
  navigationConfig.push(item);
};

/**
 * Helper function to remove navigation item
 */
export const removeNavigationItem = (id: string) => {
  const index = navigationConfig.findIndex((item) => item.id === id);
  if (index > -1) {
    navigationConfig.splice(index, 1);
  }
};

/**
 * Helper function to update badge count
 */
export const updateNavigationBadge = (id: string, badge?: number) => {
  const item = navigationConfig.find((item) => item.id === id);
  if (item) {
    item.badge = badge;
  }
};
