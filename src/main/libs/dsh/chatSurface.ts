// The emergency workbench switch and the provider's own kill switch retain
// their original meanings. Opting out of whole-page rendering disables neither.
export const isWebuiChatEnabled = () => process.env.LOBSTERAI_DSH_CHAT === 'webui'
  && process.env.LOBSTERAI_WORKBENCH_DISABLE !== '1';
