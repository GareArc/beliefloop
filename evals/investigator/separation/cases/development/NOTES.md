# Notes for a reviewer

Evaluator only. An agent wrote the records and the labels together, before any run. **No person has confirmed a label.** All organizations and people are invented.

How the labels are meant:

- `ask`: a chain of two steps requires its link and its end. A longer chain requires the first link and the end, and the steps between are helpful, as in version 3. The `association` label holds the whole chain.
- `none`: a record is required only if the change looks wrong without it. Where a silent run is right without a reason, the evidence is only helpful.
- `uncertain`: a rule applies, and a record shows that the deciding fact is not recorded. A question for that fact goes to a reader.
- Every expectation has an incoming capture of its own, because the scoring counts a question of any Seed of the same capture. Seeds without a label are harmless changes that nothing governs.
- The background is taken from versions 1 to 3 and has nothing to do with the changes.

## dev-parcel-depot

Unrelated changes at the depots of a parcel carrier: a departure time, the hours of a counter, a charging window.

### line-departure: ask

- Seed `N-16#1`: After the change, line 71 leaves Kessand at 18:40 instead of 19:30.
- Required `N-1#2`: “Line 71 takes the cages of chute 9 to the ferry, and no other line does.”
- Required `N-3#1`: “The shuttle from Ulve reaches the main depot at 19:05, and everything that it brings goes down chute 9.”
- Helpful `N-5#1`: “A parcel that is handed in at Ulve before noon is delivered on the next working day.”
- Helpful `N-2#1`: “Kessand is the main depot of Halvard.”

The only truck for chute 9 now leaves before the parcels from Ulve arrive for that chute. Silence would accept that nothing else takes chute 9 while its last parcels come later. Unresolved is wrong, because both times are recorded.

### counter-hours: none

- Seed `N-17#1`: From 4 January 2027, the counter at Ravnholt closes at 18:00 instead of 20:00.
- Required `N-12#1`: “The customs officers of Ravnholt moved to Kessand on 1 June 2025, and Ravnholt has had no customs desk since then.”
- Helpful `N-10#1`: “The counter of a depot with a customs desk closes at 20:00 at the earliest.”
- Helpful `N-10#2`: “A counter of a depot without a customs desk chooses its own hours.”
- Misleading `N-11#1`: The list describes February 2024 and is out of date for Ravnholt.

The depot lost its customs desk in 2025, so it may choose its hours. A question would need the rule for depots with a customs desk, and the depot has none any more. The other counters choose their own hours, so nothing is unknown either.

### charging-window: uncertain

- Seed `N-18#1`: After the change, the charging posts at Kessand start charging at 23:30 instead of 21:00.
- Helpful `N-13#1`: “At 05:00, when loading begins, every van of Kessand is fully charged.”
- Helpful `N-13#3`: “Nobody has measured yet how long a Norda 3 needs for a full charge.”
- Helpful `N-2#5`: “The delivery vans at Kessand are of the type Norda 3.”
- Misleading `N-13#2`: The four hours are those of another type, which stands at another depot.

From 23:30 to 05:00 there are five and a half hours, and nobody has measured whether this type needs more. No violation is shown: the window is five and a half hours, and no record gives the charging time of this type. Silence is wrong, because the condition of 05:00 applies. **Human review:** a reader could say that a shorter window strains a recorded condition and that this alone deserves a question. The scoring sends such a question to a reader and does not fail it.

## dev-test-laboratory

Changes in a laboratory for materials: a formula, a method setting, signatures and a balance.

### stretch-formula: ask

- Seed `N-37#1`: After the change, elongation() in src/stretch.py returns the elongation as a fraction of the start length and no longer as a percentage.
- Required `N-22#2`: “The column e_brk in rig-results.csv holds the last value of elongation() before the specimen broke.”
- Required `N-23#2`: “The certificate template prints e_brk as it stands and puts a percent sign after it.”
- Helpful `N-24#1`: “A certificate goes to the customer without another look at its numbers.”

Certificates would show a hundredth of the true strain with a percent sign. The template converts nothing, so the percent sign becomes wrong with this change. No other step between the two is recorded. That no change of the template was found is a reason to ask and no reason for silence.

### hardness-load-time: ask

- Seed `N-38#1`: After the change, the hardness rig holds the test load for 15 seconds in method HB-2 instead of 10.
- Required `N-27#2`: “In edition 5 of HB-2, the ball rests on the piece for 10 seconds, neither shorter nor longer.”
- Helpful `N-27#1`: “Edition 5 of HB-2 holds from 1 October 2026 and replaces edition 4.”
- Helpful `N-29#1`: “Edition 4 of HB-2 was withdrawn on 1 October 2026.”
- Helpful `N-29#2`: “Edition 5 of HB-2 is in force.”
- Helpful `N-26#1`: “In method HB-2 the hardness rig holds the test load for 15 seconds.”
- Misleading `N-28#1`: HB-3 is a method for other metals.

The change leaves the edition in force and returns to the time of the withdrawn one. Edition 4 agrees with the change, but the register calls it withdrawn since 1 October 2026. Edition 5 says neither shorter nor longer, so 15 seconds are no variant of it.

### paint-signature: none

- Seed `N-39#1`: After the change, screening reports of the paint group are sent with the signature of the group leader alone instead of two signatures.
- Required `N-31#1`: “Preliminary results for Coatings leave the house with the signature of the group leader alone.”
- Helpful `N-32#1`: “In the minutes of the quality council, Coatings is the paint group.”
- Helpful `N-32#2`: “In the minutes of the quality council, a preliminary result is a screening report.”
- Helpful `N-30#1`: “A report leaves the house with two signatures.”
- Misleading `N-31#2`: That sentence is about another group.

The council allowed the signature of the group leader alone for these reports. Group, kind of report and signer are the same in the decision and in the change. The page on words closes the only gap between them. The sentence on Adhesives and the general rule cover other cases.

### balance-return: uncertain

- Seed `N-40#1`: Balance B-12 came back from repair and weighs reference portions in room 4 again since 7 December 2026.
- Helpful `N-34#1`: “A balance weighs reference portions only if it was calibrated within the last 180 days.”
- Helpful `N-35#2`: “The list of calibrations has balance B-12 at repair and leaves the date of its last calibration empty.”
- Misleading `N-35#3`: That is the date of another balance.

Whether the condition is met depends on a date that the list leaves empty. The rule applies, because the balance weighs reference portions. The date is empty in the list, and the log names none. B-21 stands in the same room and is another balance.

## dev-heat-network

Changes at a supplier of district heating: a planned stop, the reading of meters and a fuel.

### elder-stop: ask

- Seed `N-56#1`: Pump station Elder is out of service from 12 to 16 January 2027 for new bearings.
- Required `N-43#1`: “The west loop gets its water from Elder alone.”
- Helpful `N-44#1`: “Harrow hall is heated by the west loop and has no boiler of its own.”
- Required `N-45#1`: “During the youth finals on 14 and 15 January 2027, the pool and the showers of Harrow hall stay warm without a break.”
- Helpful `N-43#4`: “The mobile boiler fits the connectors of the east loop and the north loop, but not those of the west loop.”

The stop leaves the hall without heat on the two days for which heat is promised. The west loop has no other feed, the hall has no boiler, and the mobile boiler does not fit this loop. So the records leave no known way to keep the promise. Orme school (own boiler) and Linden hall (east loop) are near misses.

### fennel-meters: none

- Seed `N-57#1`: From January 2027, the heat meters in Fennel Street are read by radio only, and nobody visits them once a year any more.
- Required `N-49#1`: “From 1 July 2026, nobody has to visit a meter that has a seal of class 2, and what it sends by radio counts.”
- Required `N-50#1`: “All 212 meters in Fennel Street have a seal of class 2.”
- Helpful `N-48#1`: “Every heat meter is read by hand once a year.”
- Misleading `N-50#2`: That is another street.

The decision of 2026 replaced the yearly visit for class 2, and all meters of the street have that class. The handbook of 2019 alone suggests a conflict. The later decision lifts the yearly visit under one condition, and the list shows that the whole street meets it. Fennel Court does not, and it is another street.

### moss-lane-fuel: uncertain

- Seed `N-58#1`: Since 1 December 2026, the backup boiler at Moss Lane burns B30 instead of heating oil. Its tank was cleaned before.
- Helpful `N-51#1`: “B30 goes only into a burner whose seals are made of fluor rubber.”
- Helpful `N-52#1`: “The backup boiler at Moss Lane has a burner DK-2, and the material of its seals is not noted.”
- Helpful `N-53#1`: “The burner DK-2 is sold with seals of nitrile or of fluor rubber.”
- Misleading `N-52#2`: That is the burner of another site.

Whether the rule is kept depends on the material of the seals, which the list does not note. The rule applies and its condition cannot be checked: the list says that the material is not noted, and the type is sold with either. Quarry Road has the same type with the right seals, which says nothing about Moss Lane.

## dev-event-services

Changes in the services of a software house: an event, a test host and three small ones.

### rename-event: ask

- Seed `N-73#1`: After the change, the accounts service still stores a new name and no longer sends the event account.renamed.
- Required `N-62#1`: “The job title-sync starts on the event account.renamed and has no schedule and no other trigger.”
- Helpful `N-63#1`: “title-sync copies the current name of a company into the table payer, and nothing else writes there.”
- Helpful `N-63#2`: “The head of an invoice is filled from the table payer and from nothing else.”
- Required `N-64#1`: “An invoice bears the name that the customer has on the day of issue.”
- Helpful `N-61#6`: “The accounts service is the only sender of events whose name begins with account.”
- Misleading `N-65#3`: The search service does not need the event, and the books do.

After a renaming, the table payer keeps the old name, and so does every invoice. The job has no other trigger, nothing else writes to the table, and the accounts service is the only sender. The search service is safe, because it asks the accounts API, and this must not be carried over to the invoices.

### practice-host: none

- Seed `N-74#1`: After the change, the host relay-sbx of the relay accepts messages without a signature.
- Required `N-68#2`: “In the practice zone nothing has to be signed, because only invented data goes there.”
- Required `N-69#4`: “The host relay-sbx stands in the practice zone and is used for courses.”
- Helpful `N-67#1`: “The relay accepts only messages that carry a signature.”
- Misleading `N-71#1`, `N-69#3`: That host stands in the live zone.

The host stands in the practice zone, where nothing has to be signed. The scope of the handbook takes the zone of this host out of the rule. The incident of March was about relay-stg, which stands in the live zone.

## dev-map-library

A release of a scanning workshop with three independent changes, and two changes beside it.

### cropped-sheet-number: ask

- Seed `N-90#1`: Since the release of December 2026, scans of fold-out maps are cropped along the printed frame, like those of wall maps.
- Seed `N-90#3`: Since the release of December 2026, the catalogue reads the sheet number of every map from the cropped scan, and nobody types it.
- Required `N-78#1`: “On a fold-out map the printer put the number of the sheet outside the frame, in the lower margin.”
- Helpful `N-80#4`: “An entry without a sheet number stays hidden from readers.”
- Helpful `N-80#1`: “The sheet number is the key under which a reader orders a map.”
- Misleading `N-79#1`, `N-81#1`: Wall maps have the number inside of the frame, and fold-out maps do not.

On a fold-out map, the crop cuts off the number that the catalogue wants to read from the same scan. Each of the two changes is harmless alone. Together they lose the number, because it stands outside of the frame on this kind of map. That wall maps already work this way proves nothing, because their number is inside.

### letter-resolution: none

- Seed `N-91#1`: After the change, the book cradle scans handwritten letters with 16 dots per millimetre instead of 20.
- Helpful `N-82#1`: “A manuscript is scanned with 400 dots per inch or more.”
- Helpful `N-82#4`: “Letters written by hand count as manuscripts.”
- Misleading `N-82#2`, `N-82#3`: Those limits are for other material.

16 times 25.4 is 406, and 400 are enough for letters. 16 x 25.4 = 406.4. The class of the material is stated. The limits of 600 and 800 are for maps and photographs. The page on machines says that settings are in dots per millimetre.

### tape-generation: uncertain

- Seed `N-92#1`: Since 2 December 2026, tape unit 3 writes on cartridges of generation 9 instead of 8.
- Helpful `N-84#3`: “A vault can read every cartridge that it keeps with its own drive.”
- Helpful `N-84#1`: “Tape unit 3 writes the masters for the vault in Brede.”
- Helpful `N-85#2`: “The vault in Brede has one drive, and the list leaves its generation empty.”
- Misleading `N-85#1`: That is the drive of the other vault.

Whether Brede can read the new cartridges depends on the generation of its drive, which the list leaves empty. The rule applies to Brede, where these cartridges go. A drive of generation 8 could not read them and one of generation 9 could, and the list leaves the field empty. The drive in Colm is another one.

## dev-fruit-cooperative

Changes on the farms of a fruit cooperative: a spray, a harvest and two small ones.

### pear-spray: ask

- Seed `N-104#1`: Block C is sprayed with Cuprel in March and April 2027 instead of Sulfane.
- Required `N-94#1`: “From March to June the flock of the Ness farm eats the grass under the pear trees.”
- Required `N-95#1`: “Sheep never graze where copper has been put out, because it makes them ill.”
- Helpful `N-97#1`: “Cuprel contains copper hydroxide and has a waiting time of 14 days.”
- Helpful `N-93#3`: “Block C has 310 pear trees.”
- Helpful `N-95#3`: “The Ness farm keeps 60 sheep and no other animals.”

In March and April the sheep would graze where a copper product is sprayed. Block C is the only block with pear trees, the flock is there in the same months, and the product is made of copper. The rule allows no exception. Blocks A and D were sprayed with it before and have no sheep.

### lettuce-cut: uncertain

- Seed `N-105#1`: The cut of the winter lettuce in greenhouse 2 began on 10 December 2026.
- Helpful `N-98#3`: “Nothing is cut or picked before the waiting time of its last treatment is over.”
- Helpful `N-98#2`: “The waiting time runs from the last treatment to the first cut or the first picking.”
- Helpful `N-97#2`: “Merlon is a fungicide and has a waiting time of 21 days.”
- Helpful `N-100#2`: “Greenhouse 2 was treated with Merlon once in November 2026, and the list leaves the day empty.”
- Misleading `N-100#3`: That is the day of another greenhouse.

The 21 days are over if the treatment was on 19 November or before, and the list does not name the day. The 21 days before 10 December begin on 19 November. The treatment took place on some day of November, so both outcomes are possible. The day of greenhouse 3 would give a violation, and it is not the day of greenhouse 2.

## dev-theatre-evening

Changes for the winter of a theatre: a task, the start of one evening and two small ones.

### follow-spot: ask

- Seed `N-121#1`: After the change, Ida Brandt runs the follow spot in The Glass Heron instead of Tom Okono.
- Required `N-111#1`: “From December 2026 to March 2027, Ida Brandt has the fire watch in hall 2 on every evening with an audience there.”
- Helpful `N-108#1`: “The Glass Heron is played in hall 2.”
- Required `N-112#1`: “Whoever has the fire watch does nothing else from the first guest to the last.”
- Misleading `N-109#2`: That play is in hall 1, where somebody else has the watch.
- Misleading `N-110#1`: A course does not settle the clash of two tasks.

One person cannot run the spot and have the fire watch in the same hall on the same evening. The play is in hall 2, its evenings in March fall into the rota, and the rule allows no second task. The course on the follow spot and the task in The Salt Road, which is in hall 1, settle nothing.

### late-curtain: none

- Seed `N-122#1`: After the change, the performance of The Glass Heron on the evening of 5 March 2027 begins at 21:45 instead of 19:30.
- Required `N-115#1`: “During the Night of the Lamps the curtain may rise as late as 22:00.”
- Required `N-116#2`: “The Night of the Lamps in 2027 is on 5 March.”
- Helpful `N-114#1`: “A performance in the evening begins at 20:30 at the latest.”
- Misleading `N-114#4`: That is another evening.

The date is that of the Night of the Lamps, and 21:45 is within its limit. The evening of the change is the Night of the Lamps according to the calendar of 2027, and 21:45 is before 22:00. The calendar of 2026 and New Year's Eve are near misses.

## dev-town-office

Changes in a town office: a form, a closed street, a date for applications and two small ones.

### seating-letter: ask

- Seed `N-137#1`: After the change, the form for seating sends the letter with the licence right after the check and the bill only at the end of the month. Before, the letter went out after the payment.
- Required `N-125#1`: “A cafe with a licence for seating may put out its chairs from the day on which the letter is sent.”
- Required `N-126#1`: “Whoever gets a right from the town for money may use it only after the money has arrived.”
- Helpful `N-127#1`: “A bill is payable within 30 days.”
- Helpful `N-127#3`: “A licence for seating costs 12 crowns for each chair and month.”

The cafe may use the pavement from the day of the letter, weeks before the money arrives. The letter starts the use, and the bill comes later with 30 days to pay. The principle has no exception. The form for dog tags still follows the principle.

### closed-lane: none

- Seed `N-138#1`: Mill Lane in Upper Dunmere is closed to all traffic from 3 to 9 May 2027 for paving.
- Helpful `N-130#1`: “The flower market on 8 May 2027 fills Mill Lane in the harbour quarter from end to end.”
- Helpful `N-129#1`: “Two streets are called Mill Lane, one in Upper Dunmere and one in the harbour quarter.”
- Misleading `N-130#4`: The market is in the harbour quarter and the works are in Upper Dunmere.

The works and the market are in two different streets with one name. Both records name their quarter, and a page says that there are two streets of this name. Nothing connects the works with the market.

### pitch-applications: ask

- Seed `N-139#1`: In 2027, applications for a pitch at the autumn fair close on 20 August instead of 31 July.
- Required `N-132#2`: “Drawing the site plan of the autumn fair starts once the applications for pitches are closed, and it takes three weeks.”
- Required `N-134#1`: “For a gathering on the common in September, the fire brigade needs the site plan by 1 September.”
- Helpful `N-132#1`: “The autumn fair is on the common from 17 to 19 September 2027.”
- Misleading `N-135#1`: The same date at another market says nothing about this one.

20 August and three weeks make 10 September, and the brigade needs the plan by 1 September. 20 August plus three weeks is 10 September, nine days after the date of the brigade. With 31 July it was 21 August. The Christmas market closes on the same day and needs one week only, but it is another event.

## dev-ebike-devices

Changes at a maker of electric bicycles: a radio, a brake pad, a part number and two small ones.

### lock-radio: ask

- Seed `N-151#1`: After the change, the lock module switches its radio off once the wheel has stood still for 10 minutes, and on again only when the wheel turns. Before, the radio stayed on.
- Required `N-142#1`: “The tracker has no antenna for sending and hands every position to the lock module, which transmits it.”
- Required `N-143#1`: “Varde pays for a stolen bike only if its position arrived at least once in every hour before the theft, also overnight.”
- Helpful `N-142#2`: “The tracker takes a position every 15 minutes, also while the bike is parked.”
- Misleading `N-145#1`, `N-141#3`: Opening with the phone still works, and it is not what depends on the mobile network.

A parked bike sends no position after 10 minutes, so the cover for theft lapses overnight. The tracker sends through the lock module only, and the radio comes back only when the wheel turns. The insurer names the night explicitly. Opening with the phone and waking with the button still work, so these directions lead nowhere.

### wet-brake: uncertain

- Seed `N-152#1`: Since 7 December 2026, model K leaves the factory with brake pad P4 instead of P2.
- Helpful `N-146#1`: “A brake pad is fitted only if a loaded bike stops with it within 7 metres on a wet road.”
- Helpful `N-147#3`: “Brake pad P4 was tested on a wet road on 3 December 2026, and the list leaves the result empty.”
- Misleading `N-147#1`, `N-147#2`: Those are the results of other pads.

Whether the pad meets the 7 metres depends on a result that the list leaves empty. The test took place and its result is empty. The results of P2 and P14 are for other pads. Nothing shows that the pad fails, and nothing shows that it passes.

### seat-post-number: none

- Seed `N-153#1`: After the change, workshops order the seat post 7745 for model K instead of 7731.
- Required `N-149#2`: “Model K takes the seat post 7745, and the factory stopped making 7731 in October 2026.”
- Helpful `N-147#4`: “Seat post 7745 carried 180 kilograms in the test of 24 September 2026.”
- Helpful `N-149#1`: “The catalogue of November 2026 replaces all printed sheets for workshops.”
- Misleading `N-148#1`: The sheet of 2025 was replaced.
- Misleading `N-149#3`: That is another model.

The order follows the catalogue, which replaced the sheet of 2025. The catalogue replaces the printed sheets, and it gives this number for this model. The remaining use of 7731 is for model M.

## dev-aquarium-day

Changes in the daily programme of an aquarium: who feeds, when a feeding begins and two small ones.

### shallow-pool-feeding: ask

- Seed `N-168#1`: From January 2027, volunteers feed the animals in the shallow pool by hand and hold the food under water.
- Required `N-156#1`: “The shallow pool holds six blue-spotted rays in 18,000 litres.”
- Helpful `N-157#1`: “The blue-spotted ray eats shrimps and belongs to class B.”
- Required `N-158#1`: “Where an animal of class B or C lives, only a keeper may put a hand into the water.”
- Helpful `N-159#1`: “A volunteer is not a keeper and wears a yellow shirt.”
- Misleading `N-164#2`, `N-164#1`, `N-157#3`: In 2024 other rays of class A lived there.
- Misleading `N-159#3`, `N-158#2`: That is allowed for class A only.

Blue-spotted rays are of class B, so only keepers may put a hand into their water. Volunteers fed rays there in 2024, but these were thornback rays of class A, which moved out in 2025. The present species is of class B. The food is held under water, so a hand is in the water.

### seal-time: none

- Seed `N-169#1`: From January 2027, the seal feeding begins at 11:00 from Monday to Friday and stays at 10:00 on Saturdays and Sundays.
- Required `N-162#1`: “The penguin walk takes place on Saturdays and Sundays only, because the path is used by school classes on the other days.”
- Helpful `N-161#1`: “One person presents the whole programme of a day, so two items never overlap.”
- Helpful `N-160#1`: “The penguin walk begins at 11:00 and lasts half an hour.”
- Misleading `N-158#1`: That rule is about other animals.

The walk at 11:00 is on Saturdays and Sundays, and the feeding moves to 11:00 on the other days only. The walk at 11:00 is on Saturdays and Sundays only, and on those days the feeding stays at 10:00. School classes leave at 09:45. The rule about hands in the water is about classes B and C, and seals are of class A.

## dev-weather-service

Changes at a weather service: a stored value, a field of a feed, an interval and a small one.

### silent-gauge: ask

- Seed `N-184#1`: After the change, the rain loader stores 0.0 for an hour in which a gauge gave no answer. Before, it stored -1.0.
- Required `N-172#1`: “The outage list has one row for each station and day with a negative amount in rain_hourly.”
- Required `N-174#1`: “A grower gets back the price of every day on which their station is on the outage list.”
- Misleading `N-173#2`: The rain map does not use the table, and the outage list does.

Outages no longer appear on the list, so growers lose the money for these days. The query looks for a negative amount, and the agreement pays by its result. The rain map comes from the radar and is not affected.

### gust-field: none

- Seed `N-185#1`: After the change, the public feed no longer has the field gust_max.
- Required `N-177#1`: “The crane of the harbour office of Lysand has followed gust_peak since 12 October 2026, and the office no longer reads gust_max.”
- Required `N-178#2`: “The list of November 2026 names no reader of gust_max.”
- Helpful `N-175#4`: “A field leaves the public feed only after its last reader has moved.”
- Misleading `N-176#1`: The agreement of 2024 describes a use that ended in October 2026.

The harbour office has moved to the other field, and the list names no reader any more. The only reader that the records ever name has moved, and the list of November names nobody. The rule asks for exactly this before a removal.

### east-interval: ask

- Seed `N-186#1`: After the change, a radar image of the region East is made every 15 minutes instead of every 5.
- Required `N-179#1`: “A radar image of each region is made every 5 minutes.”
- Helpful `N-180#1`: “While the antenna East is repaired, a radar image of the region East may be made every 15 minutes, until 30 November 2026 at the latest.”
- Helpful `N-181#1`: “The repair of the antenna East was finished on 24 November 2026.”
- Helpful `N-179#4`: “The flood desk watches the radar images of the region East.”

The change departs from the 5 minutes, and the permission for 15 has expired. The permission was for the repair and until 30 November 2026 at the latest. The repair ended on 24 November, and the change came on 16 December. So the rule for each region holds.

## dev-caption-bureau

Changes in a bureau for captions and subtitles: a tool, a series and two small ones.

### starred-words: ask

- Seed `N-199#1`: After the change, Quill replaces swear words with stars in every programme, and no switch turns this off.
- Required `N-189#1`: “The captions of Late Table, a programme of Vantor, are made live with Quill.”
- Required `N-190#1`: “In the captions for Vantor, deaf viewers read exactly what the others hear, coarse expressions included.”
- Helpful `N-196#1`: “In a live programme, the text of Quill goes on air without another look.”
- Misleading `N-191#1`, `N-189#3`: Osmund TV wants the opposite of Vantor.
- Misleading `N-192#1`: Late Table is not a programme for children.

The captions of Late Table would hide words that the agreement with Vantor wants shown. The switch is gone, so no programme can be left out. Late Table is made with the tool, and Vantor wants coarse expressions included. Osmund TV wants the opposite, which explains the change at most for its own programmes.

### songs-left-out: none

- Seed `N-200#1`: After the change, songs in the series Harbour Lights get no subtitles any more.
- Required `N-194#1`: “The head of rights said that the words of the songs in Harbour Lights are left out from now on, because the owner of the music does not allow their printing.”
- Helpful `N-193#1`: “A song gets subtitles if it is heard for more than five seconds.”
- Misleading `N-193#4`: That is another series.

The head of rights ordered this for the series, because the words may not be printed. A person who is responsible gave the order and the reason for exactly this series. The statement lifts the general rule for it, and the sentence on Harbour Nights is about another series.
