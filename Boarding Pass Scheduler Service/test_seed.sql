-- ============================================================
-- STEP 1 — airline_checkin_config + employees
-- ============================================================

INSERT INTO airline_checkin_config
    (id, airline_code, checkin_open_hours, checkin_close_minutes, created_at, updated_at)
VALUES
    (1, 'INDIGO',     48,  75, NOW(), NOW()),
    (2, 'AIRINDIA',   48, 120, NOW(), NOW()),
    (3, 'AIREXPRESS', 48,  60, NOW(), NOW()),
    (4, 'AKASA',      48,  60, NOW(), NOW())
ON CONFLICT (id) DO NOTHING;


-- employees require companies + branches (FK chain)

INSERT INTO companies
    (id, corporate_name, business_type, contract_type, agreement_validity, currency, is_active, created_at, updated_at)
VALUES
    ('cc000000-0000-0000-0000-000000000001', 'KIMS Hospitals',          'HEALTHCARE',    'CORPORATE', '2028-03-31', 'INR', TRUE, NOW(), NOW()),
    ('cc000000-0000-0000-0000-000000000002', 'Hotel Green Park',        'HOSPITALITY',   'CORPORATE', '2028-03-31', 'INR', TRUE, NOW(), NOW()),
    ('cc000000-0000-0000-0000-000000000003', 'Rucha Group',             'MANUFACTURING', 'CORPORATE', '2028-03-31', 'INR', TRUE, NOW(), NOW()),
    ('cc000000-0000-0000-0000-000000000004', 'Uniglobe Srisai Travels', 'TRAVEL_TMC',    'AGENCY',    '2028-03-31', 'INR', TRUE, NOW(), NOW()),
    ('cc000000-0000-0000-0000-000000000005', 'Toshbro Medicals',        'HEALTHCARE',    'CORPORATE', '2028-03-31', 'INR', TRUE, NOW(), NOW())
ON CONFLICT (id) DO NOTHING;


INSERT INTO branches
    (id, company_id, branch_name, branch_code, is_active, created_at, updated_at)
VALUES
    ('bb000000-0000-0000-0000-000000000001', 'cc000000-0000-0000-0000-000000000001', 'KIMS HQ Hyderabad',             'KIMS-HYD', TRUE, NOW(), NOW()),
    ('bb000000-0000-0000-0000-000000000002', 'cc000000-0000-0000-0000-000000000002', 'Hotel Green Park HQ Hyderabad', 'GP-HYD',   TRUE, NOW(), NOW()),
    ('bb000000-0000-0000-0000-000000000003', 'cc000000-0000-0000-0000-000000000003', 'Rucha Group HQ Pune',           'RG-PUNE',  TRUE, NOW(), NOW()),
    ('bb000000-0000-0000-0000-000000000004', 'cc000000-0000-0000-0000-000000000004', 'Uniglobe Srisai HQ Hyderabad',  'UG-HYD',   TRUE, NOW(), NOW()),
    ('bb000000-0000-0000-0000-000000000005', 'cc000000-0000-0000-0000-000000000005', 'Toshbro Medicals HQ Mumbai',    'TB-MUM',   TRUE, NOW(), NOW())
ON CONFLICT (id) DO NOTHING;


INSERT INTO employees
    (id, company_id, branch_id, employee_id,
     first_name, last_name, designation,
     primary_contact_number, email,
     is_active, created_at, updated_at)
VALUES
    -- KIMS Hospitals (4 employees)
    ('ee000000-0000-0000-0000-000000000001',
     'cc000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001',
     'KIMS-001', 'Rajesh',   'KONATHALA',    'Travel Desk Manager',
     '+914023011001', 'traveldesk@kimshospitals.com',        TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000002',
     'cc000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001',
     'KIMS-002', 'Suresh',   'REDDY',        'Senior Manager Operations',
     '+914023011002', 'sreddy@kimshospitals.com',            TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000003',
     'cc000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001',
     'KIMS-003', 'Anitha',   'RAO',          'HR Manager',
     '+914023011003', 'arao@kimshospitals.com',              TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000004',
     'cc000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001',
     'KIMS-004', 'Deepak',   'KAMBALE',      'Finance Executive',
     '+914023011004', 'dkambale@kimshospitals.com',          TRUE, NOW(), NOW()),

    -- Hotel Green Park (2 employees)
    ('ee000000-0000-0000-0000-000000000005',
     'cc000000-0000-0000-0000-000000000002', 'bb000000-0000-0000-0000-000000000002',
     'GP-001', 'Srinivas', 'VENKATARAMAN', 'General Manager',
     '+914027831001', 'sv@hotelgreenpark.com',               TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000006',
     'cc000000-0000-0000-0000-000000000002', 'bb000000-0000-0000-0000-000000000002',
     'GP-002', 'Priya',    'SHARMA',       'Executive Assistant',
     '+914027831002', 'psharma@hotelgreenpark.com',          TRUE, NOW(), NOW()),

    -- Rucha Group (2 employees)
    ('ee000000-0000-0000-0000-000000000007',
     'cc000000-0000-0000-0000-000000000003', 'bb000000-0000-0000-0000-000000000003',
     'RG-001', 'Vikram',  'RATHI',  'Travel Coordinator',
     '+912022811001', 'traveldesk@ruchagroup.co.in',         TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000008',
     'cc000000-0000-0000-0000-000000000003', 'bb000000-0000-0000-0000-000000000003',
     'RG-002', 'Neha',    'PATIL',  'Admin Officer',
     '+912022811002', 'npatil@ruchagroup.co.in',             TRUE, NOW(), NOW()),

    -- Uniglobe Srisai Travels (2 employees)
    ('ee000000-0000-0000-0000-000000000009',
     'cc000000-0000-0000-0000-000000000004', 'bb000000-0000-0000-0000-000000000004',
     'UG-001', 'Dominic', 'KARTHIKEYAN', 'Domestic Operations Head',
     '+914066771001', 'domops@uniglobesrisaitravel.com',     TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000010',
     'cc000000-0000-0000-0000-000000000004', 'bb000000-0000-0000-0000-000000000004',
     'UG-002', 'Lakshmi', 'IYER',         'Ticketing Executive',
     '+914066771002', 'liyer@uniglobesrisaitravel.com',      TRUE, NOW(), NOW()),

    -- Toshbro Medicals (2 employees)
    ('ee000000-0000-0000-0000-000000000011',
     'cc000000-0000-0000-0000-000000000005', 'bb000000-0000-0000-0000-000000000005',
     'TB-001', 'Nilesh', 'SALUNKE', 'Director Operations',
     '+912022911001', 'nsalunke@toshbromedicals.com',        TRUE, NOW(), NOW()),

    ('ee000000-0000-0000-0000-000000000012',
     'cc000000-0000-0000-0000-000000000005', 'bb000000-0000-0000-0000-000000000005',
     'TB-002', 'Meena',  'ARORA',   'PA to Director',
     '+912022911002', 'marora@toshbromedicals.com',          TRUE, NOW(), NOW())

ON CONFLICT (id) DO NOTHING;


-- ============================================================
-- STEP 2 — bookings
-- ============================================================
-- UUID prefix: b0000000-0000-0000-0000-00000000000X
--
-- Scenario map
--   001 CDU94H  KIMS         HYD→DEL         one-way       ELIGIBLE
--   002 TC1ZTT  Hotel GP     HYD⇄DEL         round-trip    TOO EARLY
--   003 MB3QTG  Rucha Group  BLR→BOM         one-way       ALREADY PROCESSED
--   004 PYUVRW  Toshbro      DEL→CCU         one-way       ELIGIBLE
--   005 AYHSTT  Uniglobe     MAA⇄HYD         round-trip    ELIGIBLE
--   006 QCVUXQ  KIMS         HYD→BOM→DEL     connecting    TOO EARLY
--   007 RXKP74  Rucha Group  BLR→MAA         one-way       INVALID (cancelled)
--   008 LMGF93  Hotel GP     BOM→GOI         one-way       ALREADY PROCESSED
-- ============================================================

INSERT INTO bookings
    (id, travel_request_no, trip_id,
     requestor_id, approver_id, approver_type,
     booking_platform, fare_id, pnr,
     status, total_fare, currency, created_at)
VALUES
    (
        'b0000000-0000-0000-0000-000000000001',
        'TRX-2026-0001', 1001,
        'ee000000-0000-0000-0000-000000000001',
        'ee000000-0000-0000-0000-000000000002',
        'MANAGER', 'PORTAL', 'FARE-6E-CDU94H',
        'CDU94H', 'CONFIRMED', 28500.00, 'INR',
        NOW() - INTERVAL '3 days'
    ),
    (
        'b0000000-0000-0000-0000-000000000002',
        'TRX-2026-0002', 1002,
        'ee000000-0000-0000-0000-000000000005',
        'ee000000-0000-0000-0000-000000000006',
        'MANAGER', 'TMC', 'FARE-AI-TC1ZTT',
        'TC1ZTT', 'CONFIRMED', 43200.00, 'INR',
        NOW() - INTERVAL '5 days'
    ),
    (
        'b0000000-0000-0000-0000-000000000003',
        'TRX-2026-0003', 1003,
        'ee000000-0000-0000-0000-000000000007',
        'ee000000-0000-0000-0000-000000000008',
        'HR', 'PORTAL', 'FARE-6E-MB3QTG',
        'MB3QTG', 'CONFIRMED', 17800.00, 'INR',
        NOW() - INTERVAL '4 days'
    ),
    (
        'b0000000-0000-0000-0000-000000000004',
        'TRX-2026-0004', 1004,
        'ee000000-0000-0000-0000-000000000011',
        'ee000000-0000-0000-0000-000000000012',
        'MANAGER', 'GDS', 'FARE-AI-PYUVRW',
        'PYUVRW', 'CONFIRMED', 31600.00, 'INR',
        NOW() - INTERVAL '2 days'
    ),
    (
        'b0000000-0000-0000-0000-000000000005',
        'TRX-2026-0005', 1005,
        'ee000000-0000-0000-0000-000000000009',
        'ee000000-0000-0000-0000-000000000010',
        'MANAGER', 'PORTAL', 'FARE-6E-AYHSTT',
        'AYHSTT', 'CONFIRMED', 22400.00, 'INR',
        NOW() - INTERVAL '2 days'
    ),
    (
        'b0000000-0000-0000-0000-000000000006',
        'TRX-2026-0006', 1006,
        'ee000000-0000-0000-0000-000000000001',
        'ee000000-0000-0000-0000-000000000002',
        'MANAGER', 'TMC', 'FARE-IX-QCVUXQ',
        'QCVUXQ', 'CONFIRMED', 38900.00, 'INR',
        NOW() - INTERVAL '6 days'
    ),
    (
        'b0000000-0000-0000-0000-000000000007',
        'TRX-2026-0007', 1007,
        'ee000000-0000-0000-0000-000000000007',
        'ee000000-0000-0000-0000-000000000008',
        'HR', 'PORTAL', 'FARE-AI-RXKP74',
        'RXKP74', 'CANCELLED', 14200.00, 'INR',
        NOW() - INTERVAL '1 day'
    ),
    (
        'b0000000-0000-0000-0000-000000000008',
        'TRX-2026-0008', 1008,
        'ee000000-0000-0000-0000-000000000005',
        'ee000000-0000-0000-0000-000000000006',
        'MANAGER', 'MOBILE', 'FARE-QP-LMGF93',
        'LMGF93', 'CONFIRMED', 11500.00, 'INR',
        NOW() - INTERVAL '2 days'
    )
ON CONFLICT (id) DO NOTHING;
