import React from 'react';
import { XCircle } from 'lucide-react';
import { PublicScreen, StatusIcon, SupportLine } from './PublicScreen';

interface FormNotAvailableProps {
  supportWhatsapp?: string | null;
  /** Embed widget refused by the form's allowed-hosts list. */
  message?: string;
  embedded?: boolean;
}

/** The form is missing, switched off or archived. No link to the admin app. */
export const FormNotAvailable: React.FC<FormNotAvailableProps> = ({ supportWhatsapp, message = 'This form is not available.', embedded }) => (
  <PublicScreen embedded={embedded}>
    <StatusIcon tint="#F0F4F3">
      <XCircle className="w-9 h-9 text-[#4A5A57]" aria-hidden="true" />
    </StatusIcon>
    <h1 className="text-xl font-semibold text-[#14211F]">{message}</h1>
    <SupportLine supportWhatsapp={supportWhatsapp} lead="Need help?" />
  </PublicScreen>
);
