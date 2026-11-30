import React, { useState, useEffect } from 'react';
import {
  format,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  startOfYear,
  endOfYear,
  subDays,
  subYears,
  addMonths,
  subMonths,
  parseISO,
} from 'date-fns';
import { Calendar, X } from 'lucide-react';
import { CalendarGrid } from './calendar/CalendarGrid';
import { isSameDay } from './calendar/calendarUtils';

interface DateRangePickerProps {
  startDate?: string;
  endDate?: string;
  onChange: (startDate: string | undefined, endDate: string | undefined) => void;
  placeholder?: string;
}

type PresetKey = 'this-year' | 'last-year' | 'today' | 'yesterday' | 'this-week' | 'this-month' | 'last-7-days' | 'last-30-days';

interface Preset {
  label: string;
  getValue: () => { from: Date; to: Date };
}

const presets: Record<PresetKey, Preset> = {
  'this-year': {
    label: 'This year',
    getValue: () => ({
      from: startOfYear(new Date()),
      to: endOfYear(new Date())
    })
  },
  'last-year': {
    label: 'Last year',
    getValue: () => ({
      from: startOfYear(subYears(new Date(), 1)),
      to: endOfYear(subYears(new Date(), 1))
    })
  },
  'today': {
    label: 'Today',
    getValue: () => ({
      from: new Date(),
      to: new Date()
    })
  },
  'yesterday': {
    label: 'Yesterday',
    getValue: () => {
      const yesterday = subDays(new Date(), 1);
      return {
        from: yesterday,
        to: yesterday
      };
    }
  },
  'this-week': {
    label: 'This week',
    getValue: () => ({
      from: startOfWeek(new Date(), { weekStartsOn: 1 }),
      to: endOfWeek(new Date(), { weekStartsOn: 1 })
    })
  },
  'this-month': {
    label: 'This month',
    getValue: () => ({
      from: startOfMonth(new Date()),
      to: endOfMonth(new Date())
    })
  },
  'last-7-days': {
    label: 'Last 7 days',
    getValue: () => ({
      from: subDays(new Date(), 6),
      to: new Date()
    })
  },
  'last-30-days': {
    label: 'Last 30 days',
    getValue: () => ({
      from: subDays(new Date(), 29),
      to: new Date()
    })
  }
};

export const DateRangePicker: React.FC<DateRangePickerProps> = ({
  startDate,
  endDate,
  onChange,
  placeholder = 'Filter by date range',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [tempRange, setTempRange] = useState<{ from: Date | undefined; to: Date | undefined }>(() => {
    if (startDate && endDate) {
      return {
        from: parseISO(startDate),
        to: parseISO(endDate),
      };
    }
    return { from: undefined, to: undefined };
  });

  const [selectedPreset, setSelectedPreset] = useState<PresetKey | null>(null);

  // Track which month to display in each calendar
  const [firstMonth, setFirstMonth] = useState(new Date());
  const [secondMonth, setSecondMonth] = useState(addMonths(new Date(), 1));

  // Sync with prop changes
  useEffect(() => {
    if (startDate && endDate) {
      setTempRange({
        from: parseISO(startDate),
        to: parseISO(endDate)
      });
    }
  }, [startDate, endDate]);

  const handlePresetClick = (presetKey: PresetKey) => {
    const range = presets[presetKey].getValue();
    setTempRange(range);
    setSelectedPreset(presetKey);

    // Update displayed months to match the preset range
    setFirstMonth(range.from);
    setSecondMonth(addMonths(range.from, 1));
  };

  const handleDateClick = (date: Date) => {
    setSelectedPreset(null);

    if (!tempRange.from || (tempRange.from && tempRange.to)) {
      // Start new range
      setTempRange({ from: date, to: undefined });
    } else {
      // Complete the range
      if (date < tempRange.from) {
        setTempRange({ from: date, to: tempRange.from });
      } else {
        setTempRange({ from: tempRange.from, to: date });
      }
    }
  };

  const handleApply = () => {
    if (tempRange.from && tempRange.to) {
      const formattedStart = format(tempRange.from, 'yyyy-MM-dd');
      // Calendar days, not instants: the backend applies the store time zone to both bounds.
      const formattedEnd = format(tempRange.to, 'yyyy-MM-dd');

      console.log('[DateRangePicker] Applying range:', {
        from: tempRange.from,
        to: tempRange.to,
        formattedStart,
        formattedEnd
      });

      onChange(formattedStart, formattedEnd);
      setIsOpen(false);
    }
  };

  const handleCancel = () => {
    // Reset to current values
    if (startDate && endDate) {
      setTempRange({
        from: parseISO(startDate),
        to: parseISO(endDate)
      });
    } else {
      setTempRange({ from: undefined, to: undefined });
    }
    setSelectedPreset(null);
    setIsOpen(false);
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    setTempRange({ from: undefined, to: undefined });
    setSelectedPreset(null);
    onChange(undefined, undefined);
  };

  const handleReset = () => {
    setTempRange({ from: undefined, to: undefined });
    setSelectedPreset(null);
  };

  const formatDisplayDate = () => {
    if (!tempRange.from) return placeholder;
    if (!tempRange.to) return format(tempRange.from, 'MMM dd, yyyy');
    return `${format(tempRange.from, 'MMM dd, yyyy')} - ${format(tempRange.to, 'MMM dd, yyyy')}`;
  };

  // Navigation handlers
  const handleFirstMonthPrev = () => {
    const newFirst = subMonths(firstMonth, 1);
    setFirstMonth(newFirst);
    setSecondMonth(addMonths(newFirst, 1));
  };

  const handleFirstMonthNext = () => {
    const newFirst = addMonths(firstMonth, 1);
    setFirstMonth(newFirst);
    setSecondMonth(addMonths(newFirst, 1));
  };

  const handleSecondMonthPrev = () => {
    const newSecond = subMonths(secondMonth, 1);
    setSecondMonth(newSecond);
    setFirstMonth(subMonths(newSecond, 1));
  };

  const handleSecondMonthNext = () => {
    const newSecond = addMonths(secondMonth, 1);
    setSecondMonth(newSecond);
    setFirstMonth(subMonths(newSecond, 1));
  };

  const handleFirstMonthChange = (month: number) => {
    const newDate = new Date(firstMonth.getFullYear(), month, 1);
    setFirstMonth(newDate);
    setSecondMonth(addMonths(newDate, 1));
  };

  const handleFirstYearChange = (year: number) => {
    const newDate = new Date(year, firstMonth.getMonth(), 1);
    setFirstMonth(newDate);
    setSecondMonth(addMonths(newDate, 1));
  };

  const handleSecondMonthChange = (month: number) => {
    const newDate = new Date(secondMonth.getFullYear(), month, 1);
    setSecondMonth(newDate);
    setFirstMonth(subMonths(newDate, 1));
  };

  const handleSecondYearChange = (year: number) => {
    const newDate = new Date(year, secondMonth.getMonth(), 1);
    setSecondMonth(newDate);
    setFirstMonth(subMonths(newDate, 1));
  };

  return (
    <div className="date-range-picker-container">
      <style>{`
        /* v2 tokens; a page can override any --dp-* on a parent (Finance does) */
        .date-range-picker-container {
          position: relative;
          --dp-surface: var(--card); --dp-line: var(--line); --dp-line-strong: var(--line);
          --dp-ink: var(--ink); --dp-ink-2: var(--ink-2); --dp-mute: var(--ink-3); --dp-faint: var(--ink-3);
          --dp-hover: var(--hover); --dp-hover-strong: var(--hover);
          --dp-sel: var(--pine); --dp-on-sel: var(--on-pine); --dp-range: var(--pine-soft);
          --dp-accent: var(--pine); --dp-active-bg: var(--pine-soft);
        }
        .date-range-picker-container :is(button, select):focus-visible { outline: 2px solid var(--pine); outline-offset: 2px; }

        .date-range-trigger {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 0.5rem;
          padding: 0.5rem 0.75rem;
          font-size: 0.875rem;
          border: 1px solid var(--dp-line-strong);
          border-radius: var(--r);
          background-color: var(--dp-surface);
          transition: background-color 0.15s, border-color 0.15s;
          cursor: pointer;
          width: 100%;
          max-width: 340px;
        }

        .date-range-trigger:hover {
          background-color: var(--dp-hover);
        }

        .date-range-trigger:focus-within {
          border-color: var(--dp-accent);
        }

        .date-range-trigger-main {
          display: flex;
          flex: 1;
          min-width: 0;
          padding: 0;
          border: 0;
          background: none;
          font: inherit;
          color: inherit;
          text-align: left;
          cursor: pointer;
        }

        .date-range-trigger svg { width: 16px; height: 16px; color: var(--dp-mute); flex: none; }

        .date-range-trigger-content {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          min-width: 0;
          overflow: hidden;
        }

        .date-range-trigger-text {
          color: var(--dp-ink);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .date-range-trigger-placeholder {
          color: var(--dp-mute);
        }

        .date-range-clear-btn {
          padding: 0.25rem;
          border-radius: var(--r-sm);
          transition: background-color 0.2s;
        }

        .date-range-clear-btn:hover {
          background-color: var(--dp-hover-strong);
        }

        .date-range-backdrop {
          position: fixed;
          inset: 0;
          z-index: 40;
        }

        .date-range-popover {
          position: absolute;
          top: calc(100% + 0.5rem);
          right: 0;
          background-color: var(--dp-surface);
          border: 1px solid var(--dp-line);
          border-radius: var(--r-lg);
          box-shadow: var(--shadow-menu);
          z-index: 50;
          overflow: hidden;
          display: flex;
        }

        /* Preset sidebar */
        .date-range-presets {
          width: 130px;
          padding: 0.5rem;
          border-right: 1px solid var(--dp-line);
          background-color: var(--dp-surface);
        }

        .date-range-preset-btn {
          width: 100%;
          text-align: left;
          padding: 0.5rem 0.75rem;
          font-size: 0.8125rem;
          color: var(--dp-ink-2);
          background-color: transparent;
          border: none;
          border-radius: var(--r-sm);
          transition: background-color 0.15s, border-color 0.15s;
          cursor: pointer;
          margin-bottom: 0.25rem;
        }

        .date-range-preset-btn:hover {
          background-color: var(--dp-hover);
        }

        .date-range-preset-btn.active {
          background-color: var(--dp-active-bg);
          color: var(--dp-accent);
          font-weight: 500;
        }

        /* Calendar area */
        .date-range-calendars {
          display: flex;
          flex-direction: column;
          padding: 0.75rem;
        }

        .calendars-row {
          display: flex;
          gap: 1rem;
        }

        /* Calendar grid */
        .calendar-grid-container {
          width: 256px;
        }

        .calendar-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 0.75rem;
          gap: 0.5rem;
        }

        .calendar-nav-button {
          padding: 0.5rem;
          background-color: transparent;
          border: none;
          border-radius: var(--r-sm);
          cursor: pointer;
          transition: background-color 0.2s;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .calendar-nav-button:hover {
          background-color: var(--dp-hover);
        }

        .calendar-nav-button svg {
          fill: var(--dp-ink-2);
        }

        .calendar-selects {
          display: flex;
          gap: 0.5rem;
          flex: 1;
          justify-content: center;
        }

        .calendar-month-select,
        .calendar-year-select {
          font-size: 0.875rem;
          font-weight: 500;
          color: var(--dp-ink);
          border: 1px solid var(--dp-line-strong);
          border-radius: var(--r-sm);
          padding: 0.25rem 0.5rem;
          background-color: var(--dp-surface);
          cursor: pointer;
        }

        .calendar-month-select:focus,
        .calendar-year-select:focus {
          outline: 2px solid var(--pine);
          outline-offset: 2px;
        }

        .calendar-reset-button {
          padding: 0.5rem;
          background-color: transparent;
          border: none;
          border-radius: var(--r-sm);
          cursor: pointer;
          transition: background-color 0.2s;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .calendar-reset-button svg {
          width: 20px;
          height: 20px;
        }

        .calendar-reset-button:hover {
          background-color: var(--dp-hover);
        }

        .calendar-reset-button svg {
          fill: var(--dp-mute);
        }

        .calendar-weekdays {
          display: grid;
          grid-template-columns: 32px repeat(7, 32px);
          margin-bottom: 0.5rem;
        }

        .calendar-week-header {
          font-size: 0.75rem;
          font-weight: 500;
          color: var(--dp-faint);
          text-align: center;
          padding: 0.5rem;
        }

        .calendar-weekday {
          font-size: 0.75rem;
          font-weight: 500;
          color: var(--dp-mute);
          text-align: center;
          padding: 0.5rem;
        }

        .calendar-days-grid {
          display: grid;
          grid-template-columns: 32px repeat(7, 32px);
          gap: 0;
        }

        .calendar-week-number {
          font-size: 0.75rem;
          color: var(--dp-faint);
          text-align: center;
          padding: 0.5rem 0.25rem;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .calendar-day {
          width: 32px;
          height: 32px;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 0.75rem;
          color: var(--dp-ink-2);
          cursor: pointer;
          border-radius: var(--r-sm);
          transition: background-color 0.15s, border-color 0.15s;
          position: relative;
        }

        .calendar-day:hover {
          background-color: var(--dp-hover);
        }

        .calendar-day.is-start-date,
        .calendar-day.is-end-date {
          background-color: var(--dp-sel);
          color: var(--dp-on-sel);
          font-weight: 500;
        }

        .calendar-day.is-in-range {
          background-color: var(--dp-range);
          color: var(--dp-ink-2);
        }

        .calendar-day.is-today {
          font-weight: 500;
          color: var(--dp-accent);
        }

        .calendar-day-empty {
          width: 32px;
          height: 32px;
        }

        /* Action buttons */
        .date-range-actions {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 0.5rem;
          padding-top: 0.75rem;
          border-top: 1px solid var(--dp-line);
          margin-top: 0.75rem;
        }

        .date-range-cancel-btn,
        .date-range-apply-btn {
          padding: 0.5rem 1.25rem;
          font-size: 0.875rem;
          font-weight: 500;
          border-radius: var(--r-sm);
          cursor: pointer;
          transition: background-color 0.15s, border-color 0.15s;
          border: none;
        }

        .date-range-cancel-btn {
          background-color: var(--dp-hover-strong);
          color: var(--dp-ink-2);
        }

        .date-range-cancel-btn:hover {
          background-color: var(--dp-line-strong);
        }

        .date-range-apply-btn {
          background-color: var(--dp-sel);
          color: var(--dp-on-sel);
        }

        .date-range-apply-btn:hover {
          background-color: var(--dp-ink-2);
        }

        .date-range-apply-btn:disabled {
          background-color: var(--dp-line-strong);
          color: var(--dp-faint);
          cursor: not-allowed;
        }
      `}</style>

      {/* Trigger: the clear button sits beside the opener, never inside it (a button in a button is not valid HTML) */}
      <div className="date-range-trigger">
        <button type="button" onClick={() => setIsOpen(!isOpen)} className="date-range-trigger-main">
          <div className="date-range-trigger-content">
            <Calendar />
            <span className={tempRange.from ? 'date-range-trigger-text' : 'date-range-trigger-placeholder'}>
              {formatDisplayDate()}
            </span>
          </div>
        </button>
        {tempRange.from && (
          <button
            type="button"
            onClick={handleClear}
            className="date-range-clear-btn"
            title="Clear dates"
            aria-label="Clear dates"
          >
            <X />
          </button>
        )}
      </div>

      {/* Calendar Popover */}
      {isOpen && (
        <>
          {/* Backdrop */}
          <div className="date-range-backdrop" onClick={handleCancel} />

          {/* Main Popover */}
          <div className="date-range-popover">
            {/* Left Sidebar - Presets */}
            <div className="date-range-presets">
              {(Object.keys(presets) as PresetKey[]).map((presetKey) => (
                <button
                  key={presetKey}
                  onClick={() => handlePresetClick(presetKey)}
                  className={`date-range-preset-btn ${selectedPreset === presetKey ? 'active' : ''}`}
                >
                  {presets[presetKey].label}
                </button>
              ))}
            </div>

            {/* Right Side - Calendars + Actions */}
            <div className="date-range-calendars">
              <div className="calendars-row">
                {/* First Calendar */}
                <CalendarGrid
                  year={firstMonth.getFullYear()}
                  month={firstMonth.getMonth()}
                  selectedRange={tempRange}
                  onDateClick={handleDateClick}
                  onPrevMonth={handleFirstMonthPrev}
                  onNextMonth={handleFirstMonthNext}
                  onMonthChange={handleFirstMonthChange}
                  onYearChange={handleFirstYearChange}
                  showLeftNav={true}
                  showRightNav={false}
                />

                {/* Second Calendar */}
                <CalendarGrid
                  year={secondMonth.getFullYear()}
                  month={secondMonth.getMonth()}
                  selectedRange={tempRange}
                  onDateClick={handleDateClick}
                  onPrevMonth={handleSecondMonthPrev}
                  onNextMonth={handleSecondMonthNext}
                  onMonthChange={handleSecondMonthChange}
                  onYearChange={handleSecondYearChange}
                  showReset={true}
                  onReset={handleReset}
                  showLeftNav={false}
                  showRightNav={true}
                />
              </div>

              {/* Action Buttons */}
              <div className="date-range-actions">
                <button onClick={handleCancel} className="date-range-cancel-btn">
                  Cancel
                </button>
                <button
                  onClick={handleApply}
                  disabled={!tempRange.from || !tempRange.to}
                  className="date-range-apply-btn"
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
