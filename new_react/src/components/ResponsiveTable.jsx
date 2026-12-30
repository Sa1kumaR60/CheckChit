import { Children, Fragment, cloneElement, isValidElement } from 'react';

const flatten = children => Children.toArray(children).flatMap(child =>
  isValidElement(child) && child.type === Fragment ? flatten(child.props.children) : [child],
);

const text = value => Children.toArray(value).map(child =>
  typeof child === 'string' || typeof child === 'number' ? child :
    isValidElement(child) ? text(child.props.children) : '',
).join(' ').trim();

// Keep semantic table headers on desktop and label each value in mobile cards.
export default function ResponsiveTable({ children, className = '', ...props }) {
  const sections = flatten(children);
  const head = sections.find(child => isValidElement(child) && child.type === 'thead');
  const headerRow = head && Children.toArray(head.props.children).find(isValidElement);
  const labels = headerRow ? flatten(headerRow.props.children).map(child =>
    isValidElement(child) ? text(child.props.children) : '',
  ) : [];
  const labelRow = row => {
    if (!isValidElement(row) || row.type !== 'tr') return row;
    let column = 0;
    return cloneElement(row, {}, flatten(row.props.children).map((cell, index) => {
      if (!isValidElement(cell) || !['td', 'th'].includes(cell.type)) return cell;
      const label = labels[column] || '';
      column += Number(cell.props.colSpan || 1);
      return cloneElement(cell, {
        key: `${index}-${cell.key || ''}`,
        'data-label': cell.props['data-label'] ?? label,
        'data-full-row': Number(cell.props.colSpan || 1) > 1 ? true : undefined,
      });
    }));
  };
  return <table {...props} className={`${className} mobile-card-table`}>
    {sections.map(section => isValidElement(section) && ['tbody', 'tfoot'].includes(section.type)
      ? cloneElement(section, {}, Children.map(section.props.children, labelRow)) : section)}
  </table>;
}
