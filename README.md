# SalesCast 

SalesCast is an educational sales dashboard. It summarizes uploaded CSV data and demonstrates simple sales forecasting methods. Forecasts are estimates, not guaranteed predictions; use representative, completed sales records and validate results before relying on them for business decisions.

Live App:  https://sales-forecasting-two.vercel.app/

![alt text](https://github.com/ravenfire24/sales-forecasting/blob/main/forcast.PNG)


##  Features

-  Upload your own CSV file
-  Map CSV columns and aggregate order-level data into daily totals
-  Exclude future-dated records and avoid assuming missing dates have zero sales
-  Compare forecast methods on a separate historical holdout period
-  Save forecast snapshots in the current browser and compare them with later actuals
-  Keep forecast snapshots on-device; clear them from the dashboard when they are no longer needed
-  View total sales, profit, unique orders, quantity sold, and other key metrics
-  Explore historical sales trends
-  Forecast future sales
-  Choose a forecast period
-  View forecast results in a simple dashboard
-  Responsive and user-friendly interface


## Dataset

You can use the **Superstore Sales Dataset** from Kaggle to demonstrate the application:

🔗 [Superstore Sales Dataset on Kaggle](https://www.kaggle.com/datasets/himanshuuike/superstore-sales-dataset)

Kaggle describes this as derived from the Sample Superstore dataset used for educational and analytical projects. Treat it as practice data, not verified or live business sales. This copy includes future-dated records; the dashboard excludes rows dated after today.

The dataset contains 10,000+ retail records with information including:

- Sales
- Profit
- Discount
- Products
- Dates
- Regions
- Customers

For business use, upload verified, completed transactions. To compare a saved forecast with later actuals, upload the updated CSV using the same file name and the same date and sales columns. Forecast snapshots are stored only in that browser's local storage; they are not uploaded to a server. Missing dates are not treated as zero-sales days, and only dates with actual rows are compared.

## Checking a forecast against actual sales

1. Upload the CSV and confirm the date and sales column mappings.
2. Select a forecast period and choose **Save forecast**.
3. After the forecast dates have passed, upload an updated version of the same CSV with the same file name and date/sales columns.
4. The dashboard compares saved predictions only with dates that have actual rows in the updated file. Dates without rows remain unscored rather than being assumed to have zero sales.

Saved snapshots contain forecast dates and amounts, the source file name, and selected columns. They remain in the current browser's local storage until you clear them; clearing browser data also removes them.

##  Tech Stack

- **Next.js**
- **React**
- **TypeScript**
- **Tailwind CSS**
- **Recharts**

##  Getting Started

### 1. Clone the repository
```bash
git clone https://github.com/ravenfire24/sales-forecasting.git && cd sales-forecasting
```
### 2. Install dependencies
```bash
npm  install
```
### 3. Start the development server
```bash
npm run dev
```
Open your browser and visit:
````
http://localhost:3000


