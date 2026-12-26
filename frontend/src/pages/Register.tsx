import React, { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { Button, Input } from '../components/ui-v2';
import { PasswordInput } from '../components/auth/PasswordInput';
import { AuthLayout } from '../components/auth/AuthLayout';
import { selfServePlan, TRIAL_DAYS } from '../config/plans';
import { formatCurrency } from '../utils/format';
import toast from 'react-hot-toast';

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
  const plan = selfServePlan(searchParams.get('plan'));
  const { registerTenant, isLoading } = useAuthStore();
  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
    defaultValues: { companyName: '', adminName: '', adminEmail: '', adminPassword: '' },
  });

  // Pricing-first guard: registration requires a chosen self-serve tier. Anyone
  // landing here without one (bare /register, or ?plan=enterprise) is sent to
  // pricing to pick a plan, so no signup can bypass plan selection.
  useEffect(() => {
    if (!plan) {
      navigate('/pricing', { replace: true });
    }
  }, [plan, navigate]);

  const onSubmit = async (data: RegisterFormData) => {
    try {
      // The chosen tier starts the free trial: no card and no payment step.
      await registerTenant({ ...data, planName: plan?.name });
      navigate('/onboarding');
    } catch (error: any) {
      const message = error?.response?.data?.message || error?.message || 'Registration failed';
      toast.error(message);
    }
  };

  if (!plan) return null; // the effect above is on its way to /pricing

  return (
    <AuthLayout
      title={`Start your ${TRIAL_DAYS}-day free trial`}
      subtitle={`Full access, no card needed. ${plan.displayName} is ${formatCurrency(plan.priceNGN ?? 0, 'NGN')} a month after the trial.`}
    >
      <p className="authplan">Your plan: <b>{plan.displayName}</b> <Link to="/pricing">Change plan</Link></p>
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
          {isLoading ? 'Creating account…' : 'Start free trial'}
        </Button>
      </form>
      <p className="authfoot">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthLayout>
  );
};
