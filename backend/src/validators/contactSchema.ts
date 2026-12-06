import { z } from 'zod';

export const CONTACT_TOPICS = ['Questions before I start', 'Enterprise plan', 'Help with my account', 'Something else'] as const;

/** POST /api/public/contact: the landing-page contact form. `website` is a honeypot that real visitors leave empty. */
export const contactSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(100),
  email: z.string().trim().email('That email address is not valid').max(254),
  store: z.string().trim().max(120).optional(),
  topic: z.enum(CONTACT_TOPICS),
  message: z.string().trim().min(1, 'Enter a message').max(5000),
  website: z.string().optional(),
});
