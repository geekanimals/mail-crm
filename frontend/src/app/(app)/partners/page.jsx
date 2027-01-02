'use client';
// Partners is now part of Vendors (website partner forms are its "From the website" tab): old links land there.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function PartnersPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/vendors?tab=website');
  }, [router]);
  return null;
}
