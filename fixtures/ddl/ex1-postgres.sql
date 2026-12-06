-- Synthetic: exercises/ex1/reference/schema.sql rewritten by hand in PostgreSQL (SERIAL, BYTEA, TIMESTAMP).
CREATE TABLE fleet (
  fleet_no SERIAL PRIMARY KEY,
  establish_date DATE DEFAULT CURRENT_DATE,
  district VARCHAR(20) NOT NULL CHECK (district IN ('North', 'Haifa', 'Tel Aviv', 'Center', 'Jerusalem', 'South', 'Judea and Samaria'))
);

CREATE TABLE manufacturer (
  manufacturer_no INTEGER PRIMARY KEY,
  manufacturer_name VARCHAR(30) NOT NULL
);

CREATE TABLE oil_type (
  oil_name VARCHAR(20) PRIMARY KEY
);

CREATE TABLE vehicle (
  license_plate CHAR(8) PRIMARY KEY,
  manufacture_year SMALLINT CHECK (manufacture_year > 1950),
  air_pressure REAL CHECK (air_pressure > 0),
  no_of_seats SMALLINT CHECK (no_of_seats > 0),
  license_type CHAR(1) CHECK (license_type IN ('A', 'B', 'C', 'D')),
  fleet_no INTEGER NOT NULL REFERENCES fleet (fleet_no) ON UPDATE CASCADE,
  manufacturer_no INTEGER REFERENCES manufacturer (manufacturer_no) ON UPDATE CASCADE
);

CREATE TABLE sensor (
  sensor_no INTEGER PRIMARY KEY CHECK (sensor_no > 0),
  production_date DATE,
  license_plate CHAR(8) REFERENCES vehicle (license_plate),
  installation_date DATE CHECK (installation_date <= CURRENT_DATE),
  CHECK (production_date < installation_date)
);

CREATE TABLE electric_vehicle (
  license_plate CHAR(8) PRIMARY KEY REFERENCES vehicle (license_plate) ON DELETE CASCADE ON UPDATE CASCADE,
  battery_size SMALLINT CHECK (battery_size > 0),
  km_per_battery SMALLINT CHECK (km_per_battery > 0)
);

CREATE TABLE fuel_vehicle (
  license_plate CHAR(8) PRIMARY KEY REFERENCES vehicle (license_plate) ON DELETE CASCADE ON UPDATE CASCADE,
  fuel_type VARCHAR(10) CHECK (fuel_type IN ('95', '96', '98', 'diesel', 'gas')),
  oil_name VARCHAR(20) REFERENCES oil_type (oil_name)
);

CREATE TABLE driver (
  id CHAR(9) PRIMARY KEY,
  driving_license INTEGER NOT NULL UNIQUE CHECK (driving_license > 0),
  first_name VARCHAR(30) NOT NULL,
  last_name VARCHAR(30) NOT NULL,
  license_type CHAR(1) CHECK (license_type IN ('A', 'B', 'C', 'D')),
  date_of_birth DATE,
  picture BYTEA
);

CREATE TABLE associate_to (
  license_plate CHAR(8) REFERENCES vehicle (license_plate) ON DELETE CASCADE ON UPDATE CASCADE,
  id CHAR(9) REFERENCES driver (id),
  association_date DATE,
  PRIMARY KEY (license_plate, id)
);

CREATE TABLE trip (
  trip_no SERIAL PRIMARY KEY,
  start_date TIMESTAMP NOT NULL,
  end_date TIMESTAMP,
  no_of_km SMALLINT CHECK (no_of_km > 0),
  avg_speed REAL CHECK (avg_speed > 0),
  license_plate CHAR(8),
  id CHAR(9),
  CHECK (start_date < end_date OR end_date IS NULL),
  FOREIGN KEY (license_plate, id) REFERENCES associate_to (license_plate, id)
);

CREATE TABLE datum (
  datum_no BIGINT PRIMARY KEY,
  speed REAL CHECK (speed > 0),
  longitude DOUBLE PRECISION,
  latitude DOUBLE PRECISION,
  air_pressure REAL CHECK (air_pressure > 0),
  engine_temp SMALLINT CHECK (engine_temp > 0),
  power_percentage REAL CHECK (power_percentage > 0),
  no_of_km SMALLINT CHECK (no_of_km > 0),
  outside_temp SMALLINT,
  trip_no INTEGER NOT NULL REFERENCES trip (trip_no) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE road (
  road_no INTEGER PRIMARY KEY,
  road_name VARCHAR(30) NOT NULL,
  road_type VARCHAR(20) CHECK (road_type IN ('main national', 'national', 'regional', 'local'))
);

CREATE TABLE section_of_road (
  road_no INTEGER REFERENCES road (road_no) ON DELETE CASCADE ON UPDATE CASCADE,
  section_no SMALLINT CHECK (section_no >= 0),
  speed_limit SMALLINT CHECK (speed_limit >= 0),
  start_point DOUBLE PRECISION,
  end_point DOUBLE PRECISION,
  PRIMARY KEY (road_no, section_no)
);

CREATE TABLE trip_in_section (
  trip_no INTEGER REFERENCES trip (trip_no) ON DELETE CASCADE ON UPDATE CASCADE,
  road_no INTEGER,
  section_no SMALLINT,
  PRIMARY KEY (trip_no, road_no, section_no),
  FOREIGN KEY (road_no, section_no) REFERENCES section_of_road (road_no, section_no)
);

CREATE TABLE event (
  event_no BIGSERIAL PRIMARY KEY,
  event_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  longitude DOUBLE PRECISION,
  latitude DOUBLE PRECISION,
  event_type VARCHAR(20) CHECK (event_type IN ('lane departure', 'accident', 'sudden acceleration', 'sudden braking')),
  severity_grade SMALLINT CHECK (severity_grade BETWEEN 1 AND 5),
  trip_no INTEGER NOT NULL,
  road_no INTEGER NOT NULL,
  section_no SMALLINT NOT NULL,
  FOREIGN KEY (trip_no, road_no, section_no) REFERENCES trip_in_section (trip_no, road_no, section_no)
);
