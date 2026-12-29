'use client';
// Needs you (admin): everything the CRM wants a person to decide - reply sorting, meetings, "How was the meeting?" -
// plus the planned follow-ups and the last decisions (with Undo).
import NeedsYou from '@/components/NeedsYou';

export default function NeedsYouPage() {
  return (
    <>
      <div className="page-title">
        <div>
          <h1>Needs you</h1>
          <p>The CRM reads every reply, every email sent by hand and the calendar. A meeting with a clear time, an interested reply and a meeting that is over are applied by themselves (see Decided, with Undo). Everything else, and every email to send, waits here until you press &quot;Yes, do it&quot;. The message for a follow-up is chosen here once; the CRM sends it on that date.</p>
        </div>
      </div>
      <NeedsYou />
    </>
  );
}
