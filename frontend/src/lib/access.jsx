'use client';
// Who is using the CRM pages: the admin (everything) or an HR Intern (Upload leads, Contacts to look at, Team Sheet).
// The backend checks every call too; this only decides what is shown.
import { createContext, useContext } from 'react';

const Access = createContext({ intern: false });
export const AccessProvider = Access.Provider;
export const useIntern = () => useContext(Access).intern;

/** the only CRM pages an HR Intern can open */
export const INTERN_PAGES = ['/import', '/contacts', '/sheet'];
