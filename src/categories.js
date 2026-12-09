// Search phrases for Google Places. {place} becomes e.g. "Ikeja, Lagos".
// Edit freely: each key becomes the business "category" used to pick a message template.
module.exports = {
  hotel: ['hotels in {place}', 'guest house in {place}', 'lodge in {place}', 'suites in {place}'],
  restaurant: ['restaurants in {place}', 'eatery in {place}', 'fast food in {place}', 'bar and lounge in {place}', 'bukka in {place}'],
  event_centre: ['event centre in {place}', 'event hall in {place}', 'banquet hall in {place}'],
  government: ['government office in {place}', 'ministry in {place}', 'local government secretariat in {place}', 'state agency in {place}'],
  school: ['school in {place}', 'secondary school in {place}', 'university in {place}'],
  health: ['hospital in {place}', 'clinic in {place}', 'pharmacy in {place}'],
  office: ['company office in {place}', 'bank in {place}', 'oil and gas company in {place}'],
  retail: ['supermarket in {place}', 'shopping mall in {place}', 'store in {place}', 'market in {place}'],
  small_business: ['salon in {place}', 'barbershop in {place}', 'bakery in {place}', 'car wash in {place}', 'mechanic in {place}', 'filling station in {place}'],
  religious: ['church in {place}', 'mosque in {place}'],
  estate: ['estate in {place}', 'apartments in {place}', 'real estate in {place}'],
};
