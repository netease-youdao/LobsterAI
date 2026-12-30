// Only small display hints cross the desktop boundary. A view ID is never
// an editor grant. Answering still requires a pending card on the Host.
export const ViewCard = {
  Owner: 'deep-view',
  Tool: 'show_view',
  Answer: 'answer_to_pending_view',
  RequestPrefix: 'view.',
} as const;
