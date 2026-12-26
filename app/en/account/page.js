import AccountCenter from '@/components/AccountCenter';

export const metadata = { title: 'Account center — PaintTrack' };
export const dynamic = 'force-dynamic';

export default function EnglishAccountPage() {
  return <AccountCenter locale="en" />;
}
