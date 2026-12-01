import React, { useState } from 'react';
import { Button, Input, Modal, Select } from '../ui-v2';
import { apiErrorMessage } from '../../utils/apiError';
import { DeliveryAgent } from '../../services/delivery-agents.service';
import { deliveryPartnersService } from '../../services/delivery-partners.service';
import { VEHICLE_TYPES } from '../../pages/deliveries/model';
import { useDeliveryAgentsStore } from '../../stores/deliveryAgentsStore';

interface AgentEditModalProps {
  onClose: () => void;
  agent: DeliveryAgent;
  /** The partner's base town (the partner profile). It is the one place the town is kept; the Fees tab edits the same value. */
  baseTown?: string | null;
  /** Called when the partner save failed after the person save went through, so the drawer can reload what was saved. */
  onPartialSave?: () => void;
}

export const AgentEditModal: React.FC<AgentEditModalProps> = ({
  onClose,
  agent,
  baseTown,
  onPartialSave
}) => {
  const { updateAgent } = useDeliveryAgentsStore();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formData, setFormData] = useState({
    firstName: agent.firstName,
    lastName: agent.lastName,
    email: agent.email,
    phoneNumber: agent.phoneNumber || '',
    vehicleType: agent.vehicleType || '',
    vehicleId: agent.vehicleId || '',
    baseTown: baseTown || '',
    isActive: agent.isActive
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? (e.target as HTMLInputElement).checked : value
    }));
    // Clear error for this field
    if (errors[name]) {
      setErrors((prev) => {
        const newErrors = { ...prev };
        delete newErrors[name];
        return newErrors;
      });
    }
  };

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.firstName.trim()) {
      newErrors.firstName = 'First name is required';
    }
    if (!formData.lastName.trim()) {
      newErrors.lastName = 'Last name is required';
    }
    if (!formData.email.trim()) {
      newErrors.email = 'Email is required';
    } else if (!/\S+@\S+\.\S+/.test(formData.email)) {
      newErrors.email = 'Email is invalid';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();

    if (isSubmitting || !validate()) return;

    setIsSubmitting(true);
    setSaveError(null);
    try {
      const updateData: any = {
        firstName: formData.firstName,
        lastName: formData.lastName,
        email: formData.email,
        phoneNumber: formData.phoneNumber.trim() || null,
        isActive: formData.isActive
      };

      await updateAgent(agent.id, updateData);
      // Vehicle and base town belong to the partner profile (the drawer reads them from there), so they save through the partner route.
      // The delivery fee is not here: the Fees tab owns it.
      try {
        await deliveryPartnersService.update(Number(agent.id), {
          vehicleType: formData.vehicleType || null,
          vehicleId: formData.vehicleId.trim() || null,
          baseTown: formData.baseTown.trim() || null,
        });
      } catch (error) {
        // The person part is saved: the drawer reloads, and the message says what did not save
        onPartialSave?.();
        setSaveError(`Name, email, phone and status were saved. The vehicle and base town were not saved. ${apiErrorMessage(error, 'The change could not be saved.')}`);
        return;
      }
      onClose();
    } catch (error) {
      setSaveError(apiErrorMessage(error, 'The changes could not be saved.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Edit delivery agent"
      footer={
        <>
          <Button onClick={onClose} disabled={isSubmitting}>Cancel</Button>
          <Button variant="primary" disabled={isSubmitting} onClick={() => void handleSubmit()}>
            {isSubmitting ? 'Saving...' : 'Save'}
          </Button>
        </>
      }
    >
      <form className="cform" noValidate onSubmit={(e) => void handleSubmit(e)}>
        <Input label="First name" name="firstName" value={formData.firstName} onChange={handleChange} error={errors.firstName} required />
        <Input label="Last name" name="lastName" value={formData.lastName} onChange={handleChange} error={errors.lastName} required />
        <Input label="Email" name="email" type="email" value={formData.email} onChange={handleChange} error={errors.email} required />
        <Input label="Phone number" name="phoneNumber" type="tel" value={formData.phoneNumber} onChange={handleChange} />
        <Select label="Vehicle type" name="vehicleType" value={formData.vehicleType} onChange={handleChange}>
          <option value="">Select vehicle type</option>
          {VEHICLE_TYPES.map((v) => <option key={v} value={v}>{v}</option>)}
        </Select>
        <Input label="Vehicle ID" name="vehicleId" value={formData.vehicleId} onChange={handleChange} placeholder="e.g., NG456789" />
        <Input label="Base town" name="baseTown" value={formData.baseTown} onChange={handleChange} placeholder="e.g., Accra" />
        <label className="chk span2">
          <input type="checkbox" name="isActive" checked={formData.isActive} onChange={handleChange} />
          Active
        </label>
        <button type="submit" hidden />
      </form>
      {saveError && <p className="err" role="alert">{saveError}</p>}
    </Modal>
  );
};
