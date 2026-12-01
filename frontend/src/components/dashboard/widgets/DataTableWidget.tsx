/**
 * Data Table Widget
 * Displays tabular data with sorting and pagination
 */

import React, { useMemo, useState } from 'react';
import { ChevronUp, ChevronDown, ChevronRight } from 'lucide-react';
import { DataTableConfig, WidgetProps } from '../../../config/types/dashboard';
import { formatValue } from '../../../utils/dashboard/formatters';
import { FileText } from 'lucide-react';
import { WidgetCard, WidgetEmpty, WidgetLoading } from './widgetKit';

interface DataTableWidgetProps extends WidgetProps {
  config: DataTableConfig;
}

export const DataTableWidget: React.FC<DataTableWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

  // Process table data
  const tableData = useMemo(() => {
    if (!Array.isArray(data)) return [];

    let processedData = [...data];

    // Apply sorting
    if (sortColumn) {
      processedData.sort((a, b) => {
        const aVal = a[sortColumn];
        const bVal = b[sortColumn];

        if (typeof aVal === 'number' && typeof bVal === 'number') {
          return sortDirection === 'asc' ? aVal - bVal : bVal - aVal;
        }

        const aStr = String(aVal);
        const bStr = String(bVal);
        return sortDirection === 'asc'
          ? aStr.localeCompare(bStr)
          : bStr.localeCompare(aStr);
      });
    }

    // Limit rows
    if (config.config.maxRows) {
      processedData = processedData.slice(0, config.config.maxRows);
    }

    return processedData;
  }, [data, sortColumn, sortDirection, config.config.maxRows]);

  const handleSort = (columnKey: string, sortable: boolean | undefined) => {
    if (!sortable) return;

    if (sortColumn === columnKey) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(columnKey);
      setSortDirection('desc');
    }
  };

  // Handle empty state
  if (!loading && tableData.length === 0) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty icon={<FileText />} title="No data available" height={config.height} />
      </WidgetCard>
    );
  }

  return (
    <WidgetCard title={config.title}>
      {loading ? (
        <WidgetLoading height={config.height} />
      ) : (
        <div className="tablewrap awtable" style={{ maxHeight: config.height }}>
          <table aria-label={config.title}>
            <thead>
              <tr>
                {config.config.columns.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={column.sortable && sortColumn === column.key ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {column.sortable ? (
                      <button type="button" className="awsort" onClick={() => handleSort(column.key, column.sortable)}>
                        {column.label}
                        {sortColumn === column.key && (sortDirection === 'asc' ? <ChevronUp /> : <ChevronDown />)}
                      </button>
                    ) : (
                      column.label
                    )}
                  </th>
                ))}
                {config.config.onRowClick && <th scope="col" aria-label="Open" />}
              </tr>
            </thead>
            <tbody>
              {tableData.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {config.config.columns.map((column) => (
                    <td key={column.key}>
                      {column.format
                        ? formatValue(row[column.key], column.format).formatted
                        : row[column.key]}
                    </td>
                  ))}
                  {config.config.onRowClick && (
                    <td className="awchev">
                      <ChevronRight />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {/* Show "View All" if there's more data */}
          {config.config.maxRows && data && Array.isArray(data) && data.length > config.config.maxRows && (
            <div className="awfoot">
              <button type="button" className="btn">{/* check-static:allow no action in the widget config yet (as before) */}
                View all {data.length} items
              </button>
            </div>
          )}
        </div>
      )}
    </WidgetCard>
  );
};
