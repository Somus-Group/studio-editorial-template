'use client';

import {useState} from 'react';
import {Clock3} from 'lucide-react';
import {DayPicker} from 'react-day-picker';
import {ptBR} from 'react-day-picker/locale';
import {saoPauloDateTime} from '@/lib/publication-policy';
import './schedule-picker.css';

const timeZone = 'America/Sao_Paulo';
const quickTimes = ['09:00', '12:00', '15:00', '18:00', '20:00', '21:00'];
const weekday = new Intl.DateTimeFormat('pt-BR', {weekday: 'short', timeZone});
const selectedDate = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'full', timeZone});
export const validScheduleTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function atNoon(date: string) {
  return new Date(`${date}T12:00:00-03:00`);
}

function formatTime(value: string) {
  const normalized = value.replace(/[^\d:]/g, '');
  const withSeparator = /^(\d{1,2}):(\d{0,2})$/.exec(normalized);
  if (withSeparator) return withSeparator[2] ? `${withSeparator[1].padStart(2, '0')}:${withSeparator[2]}` : normalized;
  const digits = normalized.replaceAll(':', '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
}

export default function SchedulePicker({date, time, onDate, onTime, busy}: {
  date: string;
  time: string;
  onDate: (value: string) => void;
  onTime: (value: string) => void;
  busy: boolean;
}) {
  const now = new Date();
  const current = saoPauloDateTime(now);
  const today = current.slice(0, 10);
  const tomorrow = saoPauloDateTime(new Date(atNoon(today).getTime() + 86_400_000)).slice(0, 10);
  const [month, setMonth] = useState(() => atNoon(date));
  const blockedTime = (option: string) => date === today && option <= current.slice(11);

  function selectShortcut(day: string) {
    onDate(day);
    setMonth(atNoon(day));
  }

  return <>
    <div className="schedule-controls">
      <fieldset className="schedule-control" disabled={busy}>
        <legend>Data da publicação</legend>
        <div className="schedule-shortcuts">
          {[[today, 'Hoje'], [tomorrow, 'Amanhã']].map(([day, label]) => (
            <button key={day} type="button" aria-pressed={date === day} onClick={() => selectShortcut(day)}>{label}</button>
          ))}
        </div>
        <DayPicker
          className="schedule-calendar"
          mode="single"
          required
          locale={ptBR}
          timeZone={timeZone}
          weekStartsOn={1}
          today={now}
          month={month}
          onMonthChange={setMonth}
          startMonth={atNoon(today)}
          disabled={{before: atNoon(today)}}
          selected={atNoon(date)}
          onSelect={day => onDate(saoPauloDateTime(day).slice(0, 10))}
          formatters={{formatWeekdayName: day => weekday.format(day).slice(0, 3)}}
          labels={{labelPrevious: () => 'Mês anterior', labelNext: () => 'Próximo mês'}}
        />
      </fieldset>
      <fieldset className="schedule-control" disabled={busy}>
        <legend>Horário</legend>
        <div className="schedule-hours" role="group" aria-label="Horários rápidos">
          {quickTimes.map(option => (
            <button key={option} type="button" aria-pressed={time === option} disabled={blockedTime(option)} onClick={() => onTime(option)}>{option}</button>
          ))}
        </div>
        <label className="schedule-custom-time">
          Digitar horário
          <span><Clock3 size={16} aria-hidden="true"/><input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="HH:MM"
            value={time}
            onChange={event => onTime(formatTime(event.target.value))}
          /></span>
        </label>
      </fieldset>
    </div>
    <p className="schedule-selection" aria-live="polite">
      {selectedDate.format(atNoon(date))}{validScheduleTime.test(time) ? `, às ${time}` : ''}
    </p>
  </>;
}
