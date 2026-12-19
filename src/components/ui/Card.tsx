import { ReactNode } from 'react';

interface CardProps {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}

export default function Card({ children, className = '', onClick }: CardProps) {
  return (
    <div
      className={`kz-card ${className} ${onClick ? 'cursor-pointer transition-shadow hover:shadow-md' : ''}`}
      onClick={onClick}
    >
      {children}
    </div>
  );
}

interface StatCardProps {
  title: string;
  value: string | number;
  icon: ReactNode;
  color: string;
  subtitle?: string;
  trend?: { value: number; up: boolean };
  onClick?: () => void;
}

export function StatCard({ title, value, icon, color, subtitle, trend, onClick }: StatCardProps) {
  return (
    <Card className="p-3.5 sm:p-5" onClick={onClick}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="kz-metric-label leading-snug">{title}</p>
          <p className="kz-metric-value mt-1.5 text-lg sm:text-2xl leading-tight break-words">{value}</p>
          {subtitle && <p className="text-xs text-gray-400 mt-1 truncate">{subtitle}</p>}
          {trend && (
            <p className={`text-xs mt-1 font-medium ${trend.up ? 'text-green-600' : 'text-red-600'}`}>
              {trend.up ? '↑' : '↓'} {trend.value}%
            </p>
          )}
        </div>
        <span
          className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
          style={{
            backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
            color,
          }}
          aria-hidden="true"
        >
          {icon}
        </span>
      </div>
    </Card>
  );
}
