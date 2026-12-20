/**
 * Savour delivery-network reference data: partner kitchens, service areas and
 * customer pools used when the dispatch engine builds a real job.
 */

export type RestaurantSeed = {
  name: string;
  cuisine: string;
  address: string;
  area: string;
  phone: string;
  lat: number;
  lng: number;
  prepMinutes: number;
};

export const RESTAURANTS: RestaurantSeed[] = [
  { name: "Copper Pot Kitchen", cuisine: "North Indian", address: "100 Feet Road, Indiranagar", area: "Indiranagar", phone: "080-4123-1001", lat: 12.9784, lng: 77.6408, prepMinutes: 16 },
  { name: "Bombay Sandwich Co.", cuisine: "Street food", address: "12th Main, Indiranagar", area: "Indiranagar", phone: "080-4123-1002", lat: 12.9762, lng: 77.6415, prepMinutes: 9 },
  { name: "Naru Noodle Bar", cuisine: "Asian", address: "CMH Road, Indiranagar", area: "Indiranagar", phone: "080-4123-1003", lat: 12.974, lng: 77.6433, prepMinutes: 14 },
  { name: "The Green Bowl", cuisine: "Salads & bowls", address: "5th Block, Koramangala", area: "Koramangala", phone: "080-4123-1004", lat: 12.9352, lng: 77.6245, prepMinutes: 11 },
  { name: "Meghana Grill House", cuisine: "Biryani", address: "80 Feet Road, Koramangala", area: "Koramangala", phone: "080-4123-1005", lat: 12.933, lng: 77.626, prepMinutes: 20 },
  { name: "Cafe Terra", cuisine: "Cafe & bakes", address: "4th Block, Koramangala", area: "Koramangala", phone: "080-4123-1006", lat: 12.9308, lng: 77.6338, prepMinutes: 8 },
  { name: "Dosa Theory", cuisine: "South Indian", address: "27th Main, HSR Layout", area: "HSR Layout", phone: "080-4123-1007", lat: 12.9121, lng: 77.6422, prepMinutes: 12 },
  { name: "Punjab Grill Express", cuisine: "North Indian", address: "Sector 2, HSR Layout", area: "HSR Layout", phone: "080-4123-1008", lat: 12.9145, lng: 77.6345, prepMinutes: 17 },
  { name: "Savour Signature", cuisine: "Multi-cuisine", address: "Trinity Circle, MG Road", area: "MG Road", phone: "080-4123-1009", lat: 12.9756, lng: 77.6068, prepMinutes: 15 },
  { name: "Truffle & Thyme", cuisine: "Continental", address: "Church Street, MG Road", area: "MG Road", phone: "080-4123-1010", lat: 12.9712, lng: 77.6072, prepMinutes: 18 },
  { name: "Mavalli Tiffin Express", cuisine: "South Indian", address: "11th Main, Jayanagar", area: "Jayanagar", phone: "080-4123-1011", lat: 12.925, lng: 77.5838, prepMinutes: 10 },
  { name: "Kulfi & Co.", cuisine: "Desserts", address: "4th Block, Jayanagar", area: "Jayanagar", phone: "080-4123-1012", lat: 12.9228, lng: 77.59, prepMinutes: 6 },
  { name: "Iyer's Tiffin Room", cuisine: "South Indian", address: "Sampige Road, Malleshwaram", area: "Malleshwaram", phone: "080-4123-1013", lat: 13.0035, lng: 77.5645, prepMinutes: 11 },
  { name: "Skyline Biryani Works", cuisine: "Biryani", address: "ITPL Main Road, Whitefield", area: "Whitefield", phone: "080-4123-1014", lat: 12.9719, lng: 77.7499, prepMinutes: 19 },
  { name: "Brew Lane Coffee", cuisine: "Cafe", address: "Varthur Road, Whitefield", area: "Whitefield", phone: "080-4123-1015", lat: 12.9691, lng: 77.7468, prepMinutes: 7 },
  { name: "Aroma Andhra Meals", cuisine: "Andhra", address: "24th Main, JP Nagar", area: "JP Nagar", phone: "080-4123-1016", lat: 12.9063, lng: 77.5857, prepMinutes: 13 },
];

export type AreaSeed = { name: string; lat: number; lng: number; pin: string };

export const AREAS: AreaSeed[] = [
  { name: "Indiranagar", lat: 12.9719, lng: 77.6412, pin: "560038" },
  { name: "Domlur", lat: 12.9609, lng: 77.6387, pin: "560071" },
  { name: "Koramangala", lat: 12.9352, lng: 77.6245, pin: "560034" },
  { name: "HSR Layout", lat: 12.9116, lng: 77.6389, pin: "560102" },
  { name: "BTM Layout", lat: 12.9166, lng: 77.6101, pin: "560076" },
  { name: "Jayanagar", lat: 12.925, lng: 77.5838, pin: "560041" },
  { name: "JP Nagar", lat: 12.9063, lng: 77.5857, pin: "560078" },
  { name: "Richmond Town", lat: 12.9634, lng: 77.6033, pin: "560025" },
  { name: "MG Road", lat: 12.9756, lng: 77.6068, pin: "560001" },
  { name: "Frazer Town", lat: 13.0003, lng: 77.6136, pin: "560005" },
  { name: "Malleshwaram", lat: 13.0035, lng: 77.5645, pin: "560003" },
  { name: "Rajajinagar", lat: 12.9916, lng: 77.5524, pin: "560010" },
  { name: "Hebbal", lat: 13.0358, lng: 77.597, pin: "560024" },
  { name: "Kalyan Nagar", lat: 13.0284, lng: 77.6404, pin: "560043" },
  { name: "Bellandur", lat: 12.9257, lng: 77.6784, pin: "560103" },
  { name: "Whitefield", lat: 12.9698, lng: 77.75, pin: "560066" },
  { name: "Marathahalli", lat: 12.9591, lng: 77.6974, pin: "560037" },
  { name: "Basavanagudi", lat: 12.9417, lng: 77.5738, pin: "560004" },
  { name: "Ejipura", lat: 12.9425, lng: 77.6362, pin: "560047" },
  { name: "Sarjapur Road", lat: 12.901, lng: 77.687, pin: "560035" },
];

export const CUSTOMER_FIRST_NAMES = [
  "Ananya", "Rohit", "Meera", "Karthik", "Sneha", "Vikram", "Divya", "Aditya",
  "Nisha", "Farhan", "Ishita", "Manoj", "Pooja", "Siddharth", "Ritika", "Arvind",
  "Kavya", "Naveen", "Tanvi", "Harish", "Shruti", "Deepak", "Aisha", "Varun",
];

export const CUSTOMER_LAST_INITIALS = ["S", "R", "M", "K", "P", "N", "V", "T", "B", "G", "D", "A"];

export const BUILDING_NAMES = [
  "Prestige Residency", "Brigade Heights", "Sobha Meadows", "Lakshmi Nivas",
  "Green Leaf Apartments", "Sai Enclave", "Ivy Terrace", "Sunrise Towers",
  "Krishna Kuteera", "Palm Grove", "Orchid Block", "Municipal Complex",
];

export const DROP_NOTES = [
  "Customer will meet you at the main gate.",
  "Please avoid calling after 10 PM — message instead.",
  "Take the lift to the 4th floor, flat 402.",
  "Leave at the security desk if nobody answers.",
  "Ring the bell twice, house is on the left.",
  "Call on arrival, the gate is locked.",
];

export const SUPPORT_ISSUE_CATEGORIES = [
  "I can't reach the customer",
  "Restaurant is taking too long",
  "Address or location is incorrect",
  "Vehicle problem on the way",
  "Customer refused the order",
  "Something else",
] as const;
