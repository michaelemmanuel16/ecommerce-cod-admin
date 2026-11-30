import React, { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { Button, Input } from '../components/ui-v2';
import { PasswordInput } from '../components/auth/PasswordInput';
import { AuthLayout } from '../components/auth/AuthLayout';
import toast from 'react-hot-toast';

// Only these self-serve tiers route to Paystack after signup.
const SELF_SERVE_PLANS = ['growth', 'scale'];

const registerSchema = z.object({
  companyName: z.string().min(2, 'Company name must be at least 2 characters'),
  adminName: z.string().min(2, 'Your name must be at least 2 characters'),
  adminEmail: z.string().email('Invalid email address'),
  adminPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Must contain at least one lowercase letter')
    .regex(/[0-9]/, 'Must contain at least one number')
    .regex(/[!@#$%^&*(),.?":{}|<>]/, 'Must contain at least one special character'),
});

type RegisterFormData = z.infer<typeof registerSchema>;

export const Register: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const selectedPlan = searchParams.get('plan')?.toLowerCase();
  const { registerTenant, isLoading } = useAuthStore();
  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
  });

  // Pricing-first guard: registration requires a chosen self-serve tier. Anyone
  // landing here without one (bare /register, or ?plan=enterprise) is sent to
  // pricing to pick a plan, so no signup can bypass plan selection.
  useEffect(() => {
    if (!selectedPlan || !SELF_SERVE_PLANS.includes(selectedPlan)) {
      navigate('/pricing', { replace: true });
    }
  }, [selectedPlan, navigate]);

  const onSubmit = async (data: RegisterFormData) => {
    try {
      // Pricing-first: carry the chosen tier so the tenant lands `pending`.
      const planName = selectedPlan && SELF_SERVE_PLANS.includes(selectedPlan) ? selectedPlan : undefined;
      await registerTenant({ ...data, planName });

      // Payment is collected at the END of onboarding (final step), so the tenant
      // fills in their business details before being charged. They land `pending`
      // on the chosen tier and activate from the onboarding "Done" step.
      navigate('/onboarding');
    } catch (error: any) {
      const message = error?.response?.data?.message || error?.message || 'Registration failed';
      toast.error(message);
    }
  };

  return (
    <AuthLayout title="Create your company account">
      <form onSubmit={handleSubmit(onSubmit)}>
        {/* The v2 fields do not take a ref, so each one is a Controller (value and onChange) */}
        <Controller
          name="companyName"
          control={control}
          render={({ field: { ref: _ref, ...field } }) => (
            <Input label="Company name" {...field} error={errors.companyName?.message} placeholder="Acme Deliveries Ltd." />
          )}
        />
        <Controller
          name="adminName"
          control={control}
          render={({ field: { ref: _ref, ...field } }) => (
            <Input label="Your full name" {...field} error={errors.adminName?.message} placeholder="Jane Doe" />
          )}
        />
        <Controller
          name="adminEmail"
          control={control}
          render={({ field: { ref: _ref, ...field } }) => (
            <Input label="Email" type="email" autoComplete="email" {...field} error={errors.adminEmail?.message} placeholder="jane@acme.com" />
          )}
        />
        <Controller
          name="adminPassword"
          control={control}
          render={({ field: { ref: _ref, ...field } }) => (
            <PasswordInput
              label="Password"
              autoComplete="new-password"
              {...field}
              error={errors.adminPassword?.message}
              placeholder="Min 8 chars: upper, lower, number, special"
            />
          )}
        />
        <Button type="submit" variant="primary" disabled={isLoading}>
          {isLoading ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
      <p className="authfoot">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthLayout>
  );
};
