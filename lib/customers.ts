export const sections = {
  'Customer details': ['Ledger Name', 'Short Name', 'Group Name', 'Contact Person', 'Mobile No', 'Phone No', 'Email Address', 'Address', 'Place', 'Pincode'],
  'Registration': ['TIN No', 'CST No', 'ECC No'],
  'Sales and contact details': ['Rep Name', 'Area Name', 'Web Site', 'Alter Name'],
  'Commercial details': ['Chq Print Name', 'Opening Balance', 'Debit / Credit', 'Maintain Type', 'Due Days', 'Credit Limit'],
  'Banking and remarks': ['Bank Name', 'A/c No', 'IFSC', 'Branch', 'Remarks'],
} as const;

export type CustomerField = (typeof sections)[keyof typeof sections][number];
export type CustomerDetails = Partial<Record<CustomerField, string>> & {'Ledger Name': string; 'Group Name': string};
export type Customer = CustomerDetails & {id: string};
export const fields = Object.values(sections).flat();
export const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

export function readCustomer(input: Record<string, unknown>): CustomerDetails {
  const details: Partial<CustomerDetails> = {};
  for (const key of fields) {
    const value = input?.[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || value.length > (key === 'Address' || key === 'Remarks' ? 2000 : 200))
      throw Error('Check the entry for ' + key + '.');
    details[key] = value.trim();
  }
  if (!details['Ledger Name'] || !details['Group Name']) throw Error('Enter a ledger name and group name.');
  for (const key of ['Opening Balance', 'Due Days', 'Credit Limit'] as const) {
    const value = details[key];
    if (value && (!Number.isFinite(Number(value)) || Number(value) < 0 || (key === 'Due Days' && !Number.isInteger(Number(value)))))
      throw Error('Enter a valid value for ' + key + '.');
  }
  return details as CustomerDetails;
}

export function legacyCustomer(name: string): Customer {
  return {id: 'legacy-' + normalize(name), 'Ledger Name': name.trim(), 'Group Name': 'Sundry Debtors'};
}

export function matches(customer: Customer, query: string) {
  const searchable: CustomerField[] = ['Ledger Name','Short Name','Mobile No','TIN No','CST No','ECC No'];
  return searchable.some(key => normalize(customer[key] || '').includes(normalize(query)));
}
