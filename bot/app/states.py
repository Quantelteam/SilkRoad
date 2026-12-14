from aiogram.fsm.state import State, StatesGroup


class Registration(StatesGroup):
    kind = State()          # on a team, or on your own
    solo_program = State()  # on your own: FTC or FLL parts
    solo_country = State()  # Kazakhstan or Thailand
    solo_city = State()
    program = State()
    number = State()
    name = State()
    city = State()
    join = State()


class NewListing(StatesGroup):
    type = State()
    part = State()      # part picker (see handlers/parts_picker.py)
    price = State()
    condition = State()
    photos = State()
    note = State()
    confirm = State()


class EditListing(StatesGroup):
    menu = State()
    part = State()
    price = State()
    condition = State()
    note = State()
    photos = State()


class Alerts(StatesGroup):
    part = State()      # part picker
